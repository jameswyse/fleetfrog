import { randomUUID } from "node:crypto";

import { Array, Effect, Predicate, Schema } from "effect";
import { SqlClient, type Statement } from "effect/sql";

import { LibraryKind } from "@fleetfrog/protocol/library/libraryFiles";
import { nameKey } from "@fleetfrog/protocol/library/libraryNames";

import { AuditLog } from "../activity/auditLog.ts";
import { ChangeNotices } from "../dashboard/changeNotices.ts";
import { keepPictures } from "./itemIcons.ts";
import { labelOf, projectAbove } from "./libraryTree.ts";
import { describeFiles } from "./saveContents.ts";

import type { OwnerDetail, OwnerEvent } from "@fleetfrog/protocol/domain/hubEvent";

import type { ItemState, LibraryTree, TreeItem } from "./libraryTree.ts";

export interface LibraryChange {
  readonly id: string;
  readonly kind: "save" | "organize" | "undo";
  readonly request: string;
  readonly grant: string | null;
  readonly origin: string | null;
  readonly note?: string | undefined;
  readonly undoes?: string;
  readonly item?: string;
  readonly files?: readonly string[];
  readonly upload?: string;
  readonly written?: { readonly text: string; readonly pattern: string | null };
}

const decodeKind = Schema.decodeUnknownEffect(Schema.Tuple([Schema.Struct({ kind: LibraryKind })]));

const decodeBodies = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ body: Schema.NullOr(Schema.String) })),
);

const decodeUploaded = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ position: Schema.Int, path: Schema.String })),
);

const decodeNumbered = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ item: Schema.String, id: Schema.String, number: Schema.Int })),
);

const decodeListed = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      path: Schema.String,
      file: Schema.NullOr(Schema.String),
      version: Schema.NullOr(Schema.String),
    }),
  ),
);

const stateFields = [
  "parent",
  "name",
  "description",
  "icon",
  "pinned",
  "keepTogether",
  "opensTo",
  "archive",
  "trashed",
  "released",
  "leftOutOf",
  "pageStorage",
] as const satisfies ReadonlyArray<keyof ItemState>;

export const sameState = (before: unknown, after: unknown) =>
  JSON.stringify(before) === JSON.stringify(after);

export const fieldsIn = (state: ItemState) =>
  stateFields.filter((field) => state[field] !== undefined);

export const pick = (item: ItemState, fields: ReadonlyArray<keyof ItemState>): ItemState =>
  Object.fromEntries(
    fields.flatMap((field) => (item[field] === undefined ? [] : [[field, item[field]]])),
  );

interface Difference {
  readonly id: string;
  readonly item: TreeItem;
  readonly created: boolean;
  readonly removed: boolean;
  readonly before: ItemState | null;
  readonly after: ItemState;
}

export function differences({ items, originals }: LibraryTree): readonly Difference[] {
  return [...originals].flatMap(([id, original]) => {
    const item = items.get(id);

    if (!item) {
      return original === null
        ? []
        : {
            id,
            item: original,
            created: false,
            removed: true,
            before: pick(original, stateFields),
            after: {},
          };
    }

    if (original === null) {
      return {
        id,
        item,
        created: true,
        removed: false,
        before: null,
        after: pick(item, stateFields),
      };
    }

    const fields = stateFields.filter((field) => !sameState(original[field], item[field]));

    return fields.length === 0
      ? []
      : {
          id,
          item,
          created: false,
          removed: false,
          before: pick(original, fields),
          after: pick(item, fields),
        };
  });
}

const rowOf = ({ item }: Difference) => ({
  id: item.id,
  parent: item.parent,
  project: item.project,
  is_folder: item.isFolder,
  name: item.name,
  name_key: item.name === null ? null : nameKey(item.name),
  description: item.description,
  icon: item.icon,
  pinned: item.pinned,
  keep_together: item.keepTogether,
  opens_to: item.opensTo,
  page_storage: item.pageStorage ?? null,
  archived: item.archive !== null,
  trashed: item.trashed,
  released: item.released,
  last_folder: item.lastFolder ?? null,
  left_out_of: item.leftOutOf,
});

const rowType = (sql: SqlClient.SqlClient) =>
  sql`(id uuid,parent uuid,project text,is_folder boolean,name text,name_key text,description text,
    icon text,pinned boolean,keep_together boolean,opens_to uuid,page_storage text,archived boolean,
    trashed boolean,released boolean,last_folder uuid,left_out_of uuid)`;

const writeItems = Effect.fnUntraced(function* (
  { owner }: LibraryTree,
  changed: readonly Difference[],
) {
  const sql = yield* SqlClient.SqlClient;
  const created = changed.filter((difference) => difference.created);
  const kept = changed.filter((difference) => !difference.removed);
  const freed = changed.flatMap(({ created: isNew, id }) => (isNew ? [] : [id]));

  if (freed.length > 0) {
    yield* sql`update library_items set name_key=id::text
      where id=any(${freed}::uuid[]) and name is not null`;
  }

  if (created.length > 0) {
    yield* sql`insert into library_items(id,owner,parent_id,project_id,is_folder,name,name_key)
      select id,${owner},parent,project,is_folder,name,case when name is not null then id::text end
      from jsonb_to_recordset(${JSON.stringify(created.map(rowOf))}::jsonb) r${rowType(sql)}`;
  }

  if (kept.length > 0) {
    yield* sql`update library_items i set parent_id=r.parent,name=r.name,name_key=r.name_key,
        description=r.description,icon=r.icon,pinned=r.pinned,keep_together=r.keep_together,
        opens_to=r.opens_to,page_storage=coalesce(r.page_storage,i.page_storage),
        page_storage_revision=i.page_storage_revision+(r.page_storage is not null)::integer,
        archived_at=case when r.archived then coalesce(i.archived_at,clock_timestamp()) end,
        trashed_at=case when r.trashed then
          case when i.left_out_of is distinct from r.left_out_of then now()
            else coalesce(i.trashed_at,now()) end end,
        released=r.released,last_folder=coalesce(r.last_folder,i.last_folder),
        left_out_of=r.left_out_of
      from jsonb_to_recordset(${JSON.stringify(kept.map(rowOf))}::jsonb) r${rowType(sql)}
      where i.id=r.id`;
  }
});

const writeArchives = Effect.fnUntraced(function* (
  changed: readonly Difference[],
  { origin }: LibraryChange,
) {
  const sql = yield* SqlClient.SqlClient;
  const moved = changed.filter(({ removed, after }) => !removed && after.archive !== undefined);

  const archived = moved.flatMap(({ id, item }) =>
    item.archive ? { item: id, ...item.archive } : [],
  );

  if (moved.length > 0) {
    yield* sql`delete from library_archives where item_id=any(${moved.map(({ id }) => id)}::uuid[])`;
  }

  if (archived.length > 0) {
    yield* sql`insert into library_archives(item_id,id,archived_by,reason,replaced_by,reported_origin)
      select item,id,by,reason,replacement,${origin}::jsonb
      from jsonb_to_recordset(${JSON.stringify(archived)}::jsonb)
        r(item uuid,id uuid,by text,reason text,replacement uuid)`;
  }
});

const uploadedVersions = Effect.fnUntraced(function* (
  { versions }: LibraryTree,
  upload: string | undefined,
) {
  const sql = yield* SqlClient.SqlClient;

  const files = upload
    ? yield* sql`select position,path from library_upload_files where upload_id=${upload}`.pipe(
        Effect.flatMap(decodeUploaded),
      )
    : [];

  const paths = new Map(files.map(({ position, path }) => [position, path]));

  return yield* Effect.forEach([...versions], ([item, contents]) =>
    Effect.gen(function* () {
      const base = { item, id: randomUUID() };

      if (contents.from === "Version" && contents.path === undefined) {
        return { ...base, copies: contents.version, position: null, kind: null, path: null };
      }

      const { kind: chosen = null } = contents;

      const { path, copies, position, body } =
        contents.from === "Version"
          ? {
              path: contents.path ?? "",
              copies: contents.version,
              position: null,
              body: sql`select body from library_versions where id=${contents.version}`,
            }
          : {
              path: paths.get(contents.position) ?? "",
              copies: null,
              position: contents.position,
              body: sql`select body from library_upload_files
                where upload_id=${upload} and position=${contents.position}`,
            };

      const { kind } = yield* describeFiles([path], chosen, () =>
        body.pipe(
          Effect.flatMap(decodeBodies),
          Effect.map(([found]) => found?.body ?? null),
        ),
      );

      return { ...base, copies, position, kind, path };
    }),
  );
});

const writeVersions = Effect.fnUntraced(function* (
  tree: LibraryTree,
  { id: change, upload }: LibraryChange,
) {
  const added = yield* uploadedVersions(tree, upload);

  if (added.length === 0) {
    return [];
  }

  const sql = yield* SqlClient.SqlClient;

  const rows = sql`jsonb_to_recordset(${JSON.stringify(added)}::jsonb)
    r(item uuid,id uuid,copies uuid,position integer,kind text,path text)`;

  yield* sql`update library_items i set last_version=last_version+1,changed_at=clock_timestamp()
    from ${rows} where i.id=r.item`;
  yield* sql`insert into library_versions(id,item_id,change_id,number,kind,path,size,sha256,body,
      visible_text)
    select r.id,r.item,${change},i.last_version,r.kind,f.path,f.size,f.sha256,f.body,f.visible_text
    from ${rows} join library_items i on i.id=r.item
      join library_upload_files f on f.upload_id=${upload ?? null} and f.position=r.position`;
  yield* sql`insert into library_versions(id,item_id,change_id,number,kind,path,size,sha256,body,
      visible_text,missing)
    select r.id,r.item,${change},i.last_version,coalesce(r.kind,v.kind),coalesce(r.path,v.path),
      v.size,v.sha256,v.body,v.visible_text,v.missing
    from ${rows} join library_items i on i.id=r.item join library_versions v on v.id=r.copies`;
  yield* sql`insert into library_stored_files(folder,path,item_id,version_id)
    select u.folder,f.path,u.item_id,r.id
    from ${rows} join library_uploads u on u.id=${upload ?? null}
      join library_upload_files f on f.upload_id=u.id and f.position=r.position
    union all
    select s.folder,s.path,s.item_id,r.id
    from ${rows} join library_stored_files s on s.version_id=r.copies`;
  yield* sql`insert into library_previews(version_id,media_type,data)
    select r.id,p.media_type,p.data
    from ${rows} join library_versions v on v.id=r.id
      cross join lateral (
        select media_type,data from library_previews join library_versions was on was.id=version_id
        where (was.id=r.copies or was.item_id=v.item_id)
          and was.sha256=v.sha256 and was.path=v.path
        order by was.number desc limit 1
      ) p`;

  return yield* sql`select item_id as item,id,number from library_versions
    where id=any(${added.map(({ id }) => id)}::uuid[])`.pipe(Effect.flatMap(decodeNumbered));
});

const flipVersions = Effect.fnUntraced(function* ({ versionsFlipped }: LibraryTree) {
  const flipped = [...versionsFlipped].flatMap(([item, numbers]) =>
    [...numbers].map(([number, trashed]) => ({ item, number, trashed })),
  );

  if (flipped.length === 0) {
    return;
  }

  const sql = yield* SqlClient.SqlClient;

  const rows = sql`jsonb_to_recordset(${JSON.stringify(flipped)}::jsonb)
    r(item uuid,number integer,trashed boolean)`;

  yield* sql`update library_versions v
    set trashed_at=case when r.trashed then coalesce(v.trashed_at,now()) end
    from ${rows} where v.item_id=r.item and v.number=r.number`;
});

const pathsInside = Effect.fnUntraced(function* (tree: LibraryTree, folder: TreeItem) {
  const files = yield* tree.filesUnder(folder.id);

  const above = tree.chainFrom(folder.id).length;

  return files.map((file) => {
    const within = tree.chainFrom(file.id).slice(0, -above);

    return {
      file: file.id,
      path: within.map(labelOf).toReversed().join("/"),
      renamed: within.some(({ id, name }) => {
        const original = tree.originals.get(id);

        return original !== undefined && original !== null && original.name !== name;
      }),
    };
  });
});

const latestIds = Effect.fnUntraced(function* (files: readonly string[]) {
  const sql = yield* SqlClient.SqlClient;

  const found = yield* sql`select distinct on (item_id) item_id as item,id,number
    from library_versions where item_id=any(${files}::uuid[]) and trashed_at is null and not released
    order by item_id,number desc`.pipe(Effect.flatMap(decodeNumbered));

  return new Map(found.map(({ item, id }) => [item, id]));
});

const readList = Effect.fnUntraced(function* (folder: string) {
  const sql = yield* SqlClient.SqlClient;

  return yield* sql`select path,file_id as file,file_version_id as version
    from library_folder_files where version_id=(
      select id from library_versions where item_id=${folder} and trashed_at is null
      order by number desc limit 1)
    order by position`.pipe(Effect.flatMap(decodeListed));
});

type Listed = Effect.Success<ReturnType<typeof readList>>[number];

const nextList = Effect.fnUntraced(function* (tree: LibraryTree, folder: TreeItem) {
  const previous = yield* readList(folder.id);
  const files = yield* pathsInside(tree, folder);
  const latest = yield* latestIds(files.map(({ file }) => file));
  const given = tree.kept.get(folder.id)?.paths ?? new Map<string, string>();
  const was = new Map(previous.map(({ file, path }, position) => [file, { path, position }]));
  const givenAt = new Map([...given.keys()].map((file, position) => [file, position]));
  const allGiven = files.every(({ file }) => given.has(file));

  const listed = files.map(({ file, path, renamed }) => {
    const written = given.get(file) ?? (renamed ? undefined : was.get(file)?.path);
    const isSame = written !== undefined && nameKey(written) === nameKey(path);

    return {
      path: isSame ? written : path,
      file,
      version: latest.get(file) ?? null,
    };
  });

  const placeOf = ({ file }: Listed) =>
    (allGiven ? undefined : was.get(file)?.position) ??
    previous.length + (givenAt.get(file ?? "") ?? given.size);

  return {
    previous,
    next: listed.toSorted((a, b) => placeOf(a) - placeOf(b) || (a.path < b.path ? -1 : 1)),
  };
});

const writeFolder = Effect.fnUntraced(function* (
  tree: LibraryTree,
  folder: TreeItem,
  change: string,
) {
  const { previous, next } = yield* nextList(tree, folder);
  const { saved = false, kind: chosen = null } = tree.kept.get(folder.id) ?? {};

  const unchanged = sameState(previous, next);

  if (!saved && unchanged) {
    return [];
  }

  const sql = yield* SqlClient.SqlClient;
  const original = tree.originals.get(folder.id);
  const settingChanged = original && original.opensTo !== folder.opensTo;

  const keepKind =
    settingChanged &&
    folder.versionId !== null &&
    chosen === null &&
    previous.length === next.length &&
    previous.every(({ version }, index) => version === next[index]?.version);

  const kind = keepKind
    ? yield* sql`select kind from library_versions where id=${folder.versionId}`.pipe(
        Effect.flatMap(decodeKind),
        Effect.map(([version]) => version.kind),
      )
    : chosen;

  const paths = next.map(({ path }) => path);
  const opensTo = next.findIndex(({ file }) => file === folder.opensTo);

  const described = Array.isReadonlyArrayNonEmpty(paths)
    ? yield* describeFiles(paths, kind, (position) =>
        sql`select body from library_versions where id=${next[position]?.version ?? null}`.pipe(
          Effect.flatMap(decodeBodies),
          Effect.map(([found]) => found?.body ?? null),
        ),
      )
    : { kind: "file" as const, lead: null };

  const lead = opensTo === -1 ? described.lead : opensTo;
  const id = randomUUID();

  const contentsIn = (save: Statement.Fragment) => sql`(
    select array_agg(v.sha256 order by v.sha256) from library_folder_files f
      left join library_versions v on v.id=f.file_version_id where f.version_id=${save})`;

  yield* sql`with numbered as (
      update library_items set last_version=last_version+1,changed_at=clock_timestamp()
      where id=${folder.id} returning last_version
    )
    insert into library_versions(id,item_id,change_id,number,kind,lead)
    select ${id},${folder.id},${change},last_version,${described.kind},${lead} from numbered`;
  yield* sql`insert into library_folder_files(version_id,position,path,file_id,file_version_id)
    select ${id},position-1,file->>'path',(file->>'file')::uuid,(file->>'version')::uuid
    from jsonb_array_elements(${JSON.stringify(next)}::jsonb) with ordinality as f(file,position)`;
  yield* sql`insert into library_previews(version_id,media_type,data)
    select ${id},p.media_type,p.data
    from library_versions was join library_previews p on p.version_id=was.id
      join library_folder_files before on before.version_id=was.id and before.position=was.lead
      join library_folder_files after on after.version_id=${id} and after.position=${lead}
        and after.path=before.path
      join library_versions old on old.id=before.file_version_id
      join library_versions new on new.id=after.file_version_id and new.sha256=old.sha256
        and (after.path !~* '[.](html?|gltf|glb)$' or ${contentsIn(sql`was.id`)}=${contentsIn(sql`${id}::uuid`)})
    where was.item_id=${folder.id} order by was.number desc limit 1`;

  return yield* sql`select item_id as item,id,number from library_versions where id=${id}`.pipe(
    Effect.flatMap(decodeNumbered),
  );
});

function projectBefore({ items, originals }: LibraryTree, id: string) {
  let next: string | null = id;

  while (next !== null) {
    const item: TreeItem | null | undefined = originals.has(next)
      ? originals.get(next)
      : items.get(next);

    if (!item || item.project !== null) {
      return item?.project ?? null;
    }

    next = item.parent;
  }

  return null;
}

const writeSteps = Effect.fnUntraced(function* (
  tree: LibraryTree,
  changed: readonly Difference[],
  change: string,
) {
  const versions = [...tree.versionsFlipped].flatMap(([id, moved]) => {
    const item = tree.items.get(id);

    return item
      ? {
          id,
          item,
          before: { versions: [...moved].map(([number, trashed]) => [number, !trashed]) },
          after: { versions: [...moved] },
        }
      : [];
  });

  const states = new Map(
    changed.map(({ id, item, removed, before, after }) => [
      id,
      {
        id,
        item,
        before: removed ? { ...before, removed: id } : before,
        after,
      },
    ]),
  );

  for (const [id, contents] of tree.versions) {
    if (contents.from !== "Version" || !contents.copiedFor) {
      continue;
    }

    const item = tree.items.get(id);

    if (item) {
      const state = states.get(id) ?? { id, item, before: {}, after: {} };
      const after = { ...state.after, copiedFor: contents.copiedFor };
      states.set(id, { ...state, after });
    }
  }

  const steps = [...states.values(), ...versions].map(({ id, item, before, after }, position) => ({
    position,
    id,
    name: labelOf(item),
    project: projectBefore(tree, id),
    before,
    after,
  }));

  if (steps.length > 0) {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`insert into library_change_steps(change_id,position,item_id,name,project_before,before,after)
      select ${change},position,id,name,project,nullif(before,'null'::jsonb),after
      from jsonb_to_recordset(${JSON.stringify(steps)}::jsonb)
        r(position integer,id uuid,name text,project text,before jsonb,after jsonb)`;
  }
});

interface Entry {
  readonly event: OwnerEvent;
  readonly detail: Omit<OwnerDetail, "viaClient">;
}

const trashing = (trashed: boolean): OwnerEvent => ({
  _tag: trashed ? "LibraryTrashed" : "LibraryRestored",
});

type Numbered = Effect.Success<ReturnType<typeof decodeNumbered>>[number];

const parentLabel = (tree: LibraryTree, parent: string | null) => {
  const folder = parent === null ? undefined : tree.items.get(parent);

  return folder && folder.project === null ? labelOf(folder) : null;
};

function describeDifference(tree: LibraryTree, { item, before, after }: Difference): Entry {
  const name = labelOf(item);

  if (after.trashed !== undefined) {
    return { event: trashing(after.trashed), detail: { name } };
  }

  if (after.archive !== undefined) {
    return {
      event: { _tag: after.archive === null ? "LibraryUnarchived" : "LibraryArchived" },
      detail: { name },
    };
  }

  const moved = before?.parent !== undefined;

  return {
    event: { _tag: "LibraryItemChanged" },
    detail: {
      name,
      ...(Predicate.isString(before?.name) && { previousName: before.name }),
      ...(moved &&
        projectAbove(tree, before.parent ?? null) !== projectAbove(tree, item.parent) && {
          projectsChanged: true,
        }),
      ...(moved && { folder: parentLabel(tree, item.parent) }),
      ...(after.pinned !== undefined && { pinned: after.pinned }),
      ...(after.icon !== undefined && { iconChanged: true }),
    },
  };
}

function describeEntries(
  tree: LibraryTree,
  changed: readonly Difference[],
  saved: readonly Numbered[],
): readonly Entry[] {
  const savedIds = new Set(saved.map(({ item }) => item));

  const saves = saved.flatMap(({ item: id, number }): Entry | readonly Entry[] => {
    const item = tree.items.get(id);
    const folder = tree.keptAbove(id);
    const inSavedFolder = folder && folder.id !== id && savedIds.has(folder.id);

    return !item || inSavedFolder
      ? []
      : {
          event: { _tag: "LibraryVersionSaved" },
          detail: { name: labelOf(item), version: number },
        };
  });

  const versions = [...tree.versionsFlipped].flatMap(([id, moved]) => {
    const item = tree.items.get(id);

    return item
      ? [...moved].map(([version, trashed]): Entry => ({
          event: trashing(trashed),
          detail: { name: labelOf(item), version },
        }))
      : [];
  });

  const edits = changed.flatMap((difference): Entry | readonly Entry[] =>
    difference.created || difference.removed || difference.after.released !== undefined
      ? []
      : describeDifference(tree, difference),
  );

  const createdFolders = changed.flatMap(({ created, item }): Entry | readonly Entry[] =>
    created && item.isFolder && item.project === null
      ? { event: { _tag: "LibraryItemChanged" }, detail: { name: labelOf(item) } }
      : [],
  );

  return [...saves, ...versions, ...edits, ...(saves.length > 0 ? [] : createdFolders)];
}

const recordEntries = Effect.fnUntraced(function* (
  owner: LibraryTree["owner"],
  entries: readonly Entry[],
  { grant }: LibraryChange,
) {
  const audit = yield* AuditLog;

  for (const same of Map.groupBy(entries, ({ event }) => event._tag).values()) {
    const [first, ...others] = same;

    if (first) {
      yield* audit.recordForOwner({
        owner,
        by: { grant },
        event: first.event,
        detail: { ...first.detail, ...(others.length > 0 && { others: others.length }) },
      });
    }
  }
});

export const writeChange = Effect.fn("Library.writeChange")(function* (
  tree: LibraryTree,
  change: LibraryChange,
) {
  const sql = yield* SqlClient.SqlClient;
  const { owner } = tree;
  const { id, kind, request, grant, origin, note = null, undoes = null, item = null } = change;
  const { files = null } = change;
  const { upload = null, written = { text: null, pattern: null } } = change;

  yield* sql`insert into library_changes(id,owner,kind,note,request,item_id,saved_files,undoes,saved_by,
      reported_origin,written_text,written_pattern,client_label,started_at)
    values (${id},${owner},${kind},${note},${request},${item},${files}::uuid[],${undoes},${grant},${origin}::jsonb,
      ${written.text},${written.pattern},(select label from project_grants where id=${grant} and owner=${owner}),coalesce(
        (select started_at from library_uploads where id=${upload}),clock_timestamp()))`;

  const differing = differences(tree);
  yield* keepPictures(tree);
  yield* writeItems(tree, differing);

  const changed = differing.filter(
    ({ created, removed, after }) => created || removed || fieldsIn(after).length > 0,
  );

  yield* writeArchives(changed, change);
  yield* flipVersions(tree);
  const saved = [...(yield* writeVersions(tree, change))];

  for (const folderId of tree.kept.keys()) {
    const folder = tree.items.get(folderId);

    if (folder?.keepTogether) {
      saved.push(...(yield* writeFolder(tree, folder, id)));
    }
  }

  yield* writeSteps(tree, changed, id);
  const removed = changed.flatMap((difference) => (difference.removed ? [difference.id] : []));

  if (removed.length > 0) {
    yield* sql`delete from library_items where id=any(${removed}::uuid[])`;
  }

  if (upload !== null) {
    yield* sql`delete from library_uploads where id=${upload}`;
  }

  yield* recordEntries(owner, describeEntries(tree, changed, saved), change);
  yield* sql.afterCommit(ChangeNotices.use((notices) => notices.publish(owner, ["saves"])));
});
