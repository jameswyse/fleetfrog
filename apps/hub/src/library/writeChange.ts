import { randomUUID } from "node:crypto";

import { Array, Effect, Predicate, Schema } from "effect";
import { SqlClient, type Statement } from "effect/sql";

import { nameKey } from "@fleetfrog/protocol/library/libraryNames";

import { AuditLog } from "../activity/auditLog.ts";
import { ChangeNotices } from "../dashboard/changeNotices.ts";
import { labelOf } from "./libraryTree.ts";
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
  readonly upload?: string;
  readonly written?: { readonly text: string; readonly pattern: string | null };
}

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
  "pinned",
  "keepTogether",
  "opensTo",
  "archive",
  "trashed",
  "released",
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
  pinned: item.pinned,
  keep_together: item.keepTogether,
  opens_to: item.opensTo,
  page_storage: item.pageStorage ?? null,
  archived: item.archive !== null,
  trashed: item.trashed,
  released: item.released,
  last_folder: item.lastFolder ?? null,
});

const rowType = (sql: SqlClient.SqlClient) =>
  sql`(id uuid,parent uuid,project text,is_folder boolean,name text,name_key text,description text,
    pinned boolean,keep_together boolean,opens_to uuid,page_storage text,archived boolean,
    trashed boolean,released boolean,last_folder uuid)`;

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
        description=r.description,pinned=r.pinned,keep_together=r.keep_together,
        opens_to=r.opens_to,page_storage=coalesce(r.page_storage,i.page_storage),
        page_storage_revision=i.page_storage_revision+(r.page_storage is not null)::integer,
        archived_at=case when r.archived then coalesce(i.archived_at,clock_timestamp()) end,
        trashed_at=case when r.trashed then coalesce(i.trashed_at,clock_timestamp()) end,
        released=r.released,last_folder=coalesce(r.last_folder,i.last_folder)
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

      if (contents.from === "Version") {
        return { ...base, copies: contents.version, position: null, kind: null };
      }

      const { position, kind: chosen = null } = contents;
      const path = paths.get(position) ?? "";

      const { kind } = yield* describeFiles([path], chosen, () =>
        sql`select body from library_upload_files
          where upload_id=${upload} and position=${position}`.pipe(
          Effect.flatMap(decodeBodies),
          Effect.map(([found]) => found?.body ?? null),
        ),
      );

      return { ...base, copies: null, position, kind };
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
    r(item uuid,id uuid,copies uuid,position integer,kind text)`;

  yield* sql`update library_items i set last_version=last_version+1,changed_at=clock_timestamp()
    from ${rows} where i.id=r.item`;
  yield* sql`insert into library_versions(id,item_id,change_id,number,kind,path,size,sha256,body,
      visible_text)
    select r.id,r.item,${change},i.last_version,r.kind,f.path,f.size,f.sha256,f.body,f.visible_text
    from ${rows} join library_items i on i.id=r.item
      join library_upload_files f on f.upload_id=${upload ?? null} and f.position=r.position`;
  yield* sql`insert into library_versions(id,item_id,change_id,number,kind,path,size,sha256,body,
      visible_text,missing)
    select r.id,r.item,${change},i.last_version,v.kind,v.path,v.size,v.sha256,v.body,v.visible_text,
      v.missing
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

const moveVersions = Effect.fnUntraced(function* ({ versionsMoved, items }: LibraryTree) {
  const moved = [...versionsMoved].flatMap(([item, numbers]) =>
    [...numbers].map(([number, trashed]) => ({ item, number, trashed })),
  );

  if (moved.length === 0) {
    return;
  }

  const sql = yield* SqlClient.SqlClient;

  const rows = sql`jsonb_to_recordset(${JSON.stringify(moved)}::jsonb)
    r(item uuid,number integer,trashed boolean)`;

  yield* sql`update library_versions v
    set trashed_at=case when r.trashed then coalesce(v.trashed_at,clock_timestamp()) end
    from ${rows} where v.item_id=r.item and v.number=r.number`;

  const folders = [...versionsMoved.keys()].flatMap((id) => {
    const folder = items.get(id);

    return folder?.keepTogether ? { id, shown: folder.versionId } : [];
  });

  if (folders.length > 0) {
    const ids = folders.map(({ id }) => id);

    const listedBy = (saves: Statement.Fragment) => sql`v.id in (
      select file_version_id from library_folder_files where version_id in (${saves}))`;

    const movedTo = (trashed: boolean) => sql`select s.id from ${rows} join library_versions s
      on s.item_id=r.item and s.number=r.number where r.item=any(${ids}::uuid[])
        and r.trashed=${trashed}`;

    const files = sql`with recursive inside as (
        select id from library_items where id=any(${ids}::uuid[])
        union all
        select i.id from library_items i join inside f on i.parent_id=f.id
      )`;

    const belongs = sql`v.item_id in (select id from library_items
      where released or id in (select id from inside))`;

    yield* sql`${files} update library_versions v set released=true
      where ${belongs} and ${listedBy(movedTo(true))} and not exists (
        select 1 from library_folder_files f join library_versions s on s.id=f.version_id
        where f.file_version_id=v.id and s.trashed_at is null)`;
    yield* sql`${files} update library_versions v set released=false
      where ${belongs} and ${listedBy(movedTo(false))}`;
    yield* sql`${files} update library_versions v set released=false,trashed_at=null
      where ${belongs} and ${listedBy(
        sql`select unnest(${folders.flatMap(({ shown }) => shown ?? [])}::uuid[])`,
      )}`;
  }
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
  const previous = (yield* readList(folder.id)).filter(({ file }) => file !== null);
  const files = yield* pathsInside(tree, folder);
  const latest = yield* latestIds(files.map(({ file }) => file));
  const given = tree.kept.get(folder.id)?.paths ?? new Map<string, string>();
  const was = new Map(previous.map(({ file, path }, position) => [file, { path, position }]));
  const givenAt = new Map([...given.keys()].map((file, position) => [file, position]));
  const allGiven = files.every(({ file }) => given.has(file));

  const listed = files.map(({ file, path, renamed }) => {
    const before = was.get(file);
    const same = before && !renamed && nameKey(before.path) === nameKey(path);

    return {
      path: given.get(file) ?? (same ? before.path : path),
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

  if (!saved && sameState(previous, next)) {
    return [];
  }

  const sql = yield* SqlClient.SqlClient;
  const paths = next.map(({ path }) => path);
  const opensTo = next.findIndex(({ file }) => file === folder.opensTo);

  const described = Array.isReadonlyArrayNonEmpty(paths)
    ? yield* describeFiles(paths, chosen, (position) =>
        sql`select body from library_versions where id=${next[position]?.version ?? null}`.pipe(
          Effect.flatMap(decodeBodies),
          Effect.map(([found]) => found?.body ?? null),
        ),
      )
    : { kind: "file" as const, lead: null };

  const lead = opensTo === -1 ? described.lead : opensTo;
  const id = randomUUID();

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
    where was.item_id=${folder.id} order by was.number desc limit 1`;

  return yield* sql`select item_id as item,id,number from library_versions where id=${id}`.pipe(
    Effect.flatMap(decodeNumbered),
  );
});

const writeSteps = Effect.fnUntraced(function* (
  tree: LibraryTree,
  changed: readonly Difference[],
  change: string,
) {
  const versions = [...tree.versionsMoved].flatMap(([id, moved]) => {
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

  const steps = [...changed, ...versions].map(({ id, item, before, after }, position) => ({
    position,
    id,
    name: labelOf(item),
    before,
    after,
  }));

  if (steps.length > 0) {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`insert into library_change_steps(change_id,position,item_id,name,before,after)
      select ${change},position,id,name,nullif(before,'null'::jsonb),after
      from jsonb_to_recordset(${JSON.stringify(steps)}::jsonb)
        r(position integer,id uuid,name text,before jsonb,after jsonb)`;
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

const projectOf = (tree: LibraryTree, parent: string | null) =>
  tree.chainFrom(parent).find(({ project }) => project !== null)?.project ?? null;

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
        projectOf(tree, before.parent ?? null) !== projectOf(tree, item.parent) && {
          projectsChanged: true,
        }),
      ...(moved && { folder: parentLabel(tree, item.parent) }),
      ...(after.pinned !== undefined && { pinned: after.pinned }),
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

  const versions = [...tree.versionsMoved].flatMap(([id, moved]) => {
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
  const { upload = null, written = { text: null, pattern: null } } = change;

  yield* sql`insert into library_changes(id,owner,kind,note,request,item_id,undoes,saved_by,
      reported_origin,written_text,written_pattern,started_at)
    values (${id},${owner},${kind},${note},${request},${item},${undoes},${grant},${origin}::jsonb,
      ${written.text},${written.pattern},coalesce(
        (select started_at from library_uploads where id=${upload}),clock_timestamp()))`;

  const changed = differences(tree);
  yield* writeItems(tree, changed);
  yield* writeArchives(changed, change);
  yield* moveVersions(tree);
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
