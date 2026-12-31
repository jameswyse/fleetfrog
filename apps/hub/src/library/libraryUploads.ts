import { createHash, randomBytes, randomUUID } from "node:crypto";

import { Array, Duration, Effect, Result, Schema, Stream, SubscriptionRef } from "effect";
import { SqlClient } from "effect/sql";

import { Conflict, CurrentCaller } from "@fleetfrog/protocol/dashboard/clientRpcs";
import { UserId } from "@fleetfrog/protocol/domain/user";
import { LibrarySaving, SaveToLibrary } from "@fleetfrog/protocol/library/libraryChanges";
import { LibraryKind } from "@fleetfrog/protocol/library/libraryFiles";
import {
  LibraryAllowanceExceeded,
  LibraryChecksumNeeded,
  LibraryFileTooLarge,
  LibraryFileUnexpected,
  LibraryFull,
  LibraryItemMissing,
  LibrarySave,
  LibrarySaveProgress,
  libraryUploadsPath,
  LibraryUploadClosed,
  LibraryUploadDamaged,
  resumableFileBytes,
} from "@fleetfrog/protocol/library/libraryItem";
import { nameKey } from "@fleetfrog/protocol/library/libraryNames";

import { hashGrant } from "../client/clientGrants.ts";
import { reportedOrigin } from "../history/reportedOrigin.ts";
import { librarySavePattern } from "../history/saveWriters.ts";
import { isoTime } from "../history/sessionHeader.ts";
import { transaction } from "../persistence/transaction.ts";
import { ProjectStore } from "../projects/projectStore.ts";
import { LibrarySettingsStore } from "../settings/librarySettingsStore.ts";
import { claimLibrary, requireLibrary } from "./installedLibrary.ts";
import { libraryEditor, projectsReady } from "./libraryAccess.ts";
import { storedFiles } from "./libraryBytes.ts";
import { LibraryStorage } from "./libraryStorage.ts";
import { openTree } from "./libraryTree.ts";
import { keepsBody, readableText } from "./saveContents.ts";
import { saveFiles } from "./saveFiles.ts";
import { saveItem, unsorted, type FilesInSave } from "./saveItem.ts";
import { findSimilar } from "./similarFiles.ts";
import { pathInside, splitPath } from "./treeEdits.ts";
import { visibleText } from "./visibleText.ts";
import { writeChange } from "./writeChange.ts";

import type { StorageError } from "../persistence/storageFailure.ts";
import type { LibraryTree, TreeItem } from "./libraryTree.ts";

const uploadsClose = "24 hours";
const largestReserve = 5 * 1024 ** 3;
const idleUpload = Duration.minutes(2);

const { into, remove, keepTogether, opensTo, note } = SaveToLibrary.fields;

export const SavePlan = Schema.TaggedUnion({
  Item: { to: LibrarySave.fields.to, kind: Schema.optionalKey(LibraryKind) },
  Files: {
    into,
    remove,
    keepTogether,
    opensTo,
    note,
    agreed: Schema.Boolean,
    details: Schema.Array(
      Schema.Struct({
        replaces: Schema.optionalKey(Schema.Struct({ id: Schema.String, version: Schema.Int })),
        description: Schema.optionalKey(Schema.String),
      }),
    ),
  },
});
export type SavePlan = typeof SavePlan.Type;

const encodePlan = Schema.encodeEffect(Schema.fromJsonString(SavePlan));
const encodeItemSave = Schema.encodeEffect(Schema.fromJsonString(LibrarySave));
const encodeFilesSave = Schema.encodeEffect(Schema.fromJsonString(SaveToLibrary));

const decodeProgress = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      item: Schema.String,
      expiresAt: Schema.String,
      waiting: Schema.Array(Schema.String),
    }),
  ),
);

const Open = Schema.Struct({
  save: Schema.String,
  owner: UserId,
  item: Schema.String,
  folder: Schema.String,
  isItem: Schema.Boolean,
});
type OpenSave = typeof Open.Type;

const decodeUpload = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      ...Open.fields,
      trashed: Schema.Boolean,
      file: Schema.NullOr(
        Schema.Struct({
          size: Schema.Int,
          sha256: Schema.NullOr(Schema.String),
          received: Schema.Boolean,
        }),
      ),
    }),
  ),
);

const decodeReady = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      plan: SavePlan,
      request: Schema.String,
      grant: Schema.NullOr(Schema.String),
      origin: Schema.NullOr(Schema.String),
      allowed: Schema.Boolean,
      waiting: Schema.Boolean,
    }),
  ),
);

const decodeFiles = Schema.decodeUnknownEffect(
  Schema.NonEmptyArray(
    Schema.Struct({
      position: Schema.Int,
      path: Schema.String,
      sameAs: Schema.NullOr(Schema.String),
    }),
  ),
);

const decodeSaved = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      id: Schema.String,
      name: Schema.String,
      version: Schema.Int,
    }),
  ),
);

const decodeNumbers = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ version: Schema.Int })),
);

const decodeSame = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      position: Schema.Int,
      item: Schema.String,
      folder: Schema.String,
      path: Schema.String,
      size: Schema.Finite,
    }),
  ),
);

const decodeReserved = Schema.decodeUnknownEffect(
  Schema.Tuple([
    Schema.Struct({
      bytes: Schema.Finite,
      large: Schema.Array(
        Schema.Struct({ folder: Schema.String, path: Schema.String, size: Schema.Finite }),
      ),
    }),
  ]),
);

const decodeMatches = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ matches: Schema.Boolean, item: Schema.NullOr(Schema.String) })),
);

type SaveResult = LibrarySaveProgress | LibrarySaving;

const uploadAddress = (token: string) => `${libraryUploadsPath}/${token}`;
const hash = (request: string) => createHash("sha256").update(request).digest("hex");
const grantOf = (caller: CurrentCaller["Service"]) => (caller._tag === "Grant" ? caller.id : null);

interface NewSave {
  readonly save: string;
  readonly request: string;
  readonly plan: SavePlan;
  readonly agent?: Pick<SaveToLibrary, "app" | "model">;
  readonly files: LibrarySave["files"];
}

const stillAllowed = (sql: SqlClient.SqlClient) => sql`(u.saved_by is null or exists (
  select 1 from project_grants g where g.owner=u.owner and g.id=u.saved_by and g.access='edit'))`;

const readSaved = Effect.fnUntraced(function* (
  { save, isItem }: Pick<OpenSave, "save" | "isItem">,
  item: string | null,
): Effect.fn.Return<SaveResult, StorageError, SqlClient.SqlClient> {
  const sql = yield* SqlClient.SqlClient;

  const [main] = yield* sql`select number as version from library_versions
    where change_id=${save} and item_id=${item}`.pipe(Effect.flatMap(decodeNumbers));

  if (isItem && item !== null) {
    return LibrarySaveProgress.cases.Saved.make({ save, item, version: main?.version ?? 1 });
  }

  const files = yield* sql`select i.id,coalesce(i.name,'') as name,v.number as version
    from library_changes c cross join unnest(c.saved_files) with ordinality s(id,place)
      join library_items i on i.id=s.id cross join lateral (
        select v.number from library_versions v join library_changes made on made.id=v.change_id
        where v.item_id=i.id and made.sequence<=c.sequence
        order by made.id=c.id desc,v.trashed_at is null desc,v.number desc limit 1
      ) v
    where c.id=${save} order by s.place`.pipe(Effect.flatMap(decodeSaved));

  return LibrarySaving.cases.Saved.make({
    save,
    folder: item === null ? null : { id: item, version: main?.version ?? null },
    files,
  });
});

const findSaved = Effect.fnUntraced(function* (open: Pick<OpenSave, "save" | "isItem">) {
  const sql = yield* SqlClient.SqlClient;

  const [found] = yield* sql`select true as matches,item_id as item from library_changes
    where id=${open.save}`.pipe(Effect.flatMap(decodeMatches));

  return found ? yield* readSaved(open, found.item) : null;
});

const readWaiting = Effect.fnUntraced(function* (
  { save, isItem }: Pick<OpenSave, "save" | "isItem">,
  address: string,
): Effect.fn.Return<SaveResult, LibraryUploadClosed | StorageError, SqlClient.SqlClient> {
  const sql = yield* SqlClient.SqlClient;

  const [found] = yield* sql`select item_id as item,
      ${isoTime(sql, sql`expires_at`)} as "expiresAt",
      array(select path from library_upload_files where upload_id=u.id and not received
        and same_as is null order by position) as waiting
    from library_uploads u where id=${save}`.pipe(Effect.flatMap(decodeProgress));

  if (!found) {
    return (yield* findSaved({ save, isItem })) ?? (yield* new LibraryUploadClosed());
  }

  const { item, ...waiting } = found;
  const uploading = { save, address, ...waiting };

  return isItem
    ? LibrarySaveProgress.cases.Uploading.make({ ...uploading, item })
    : LibrarySaving.cases.Uploading.make(uploading);
});

const applyPlan = Effect.fnUntraced(function* (
  tree: LibraryTree,
  {
    plan,
    item,
    files,
  }: { readonly plan: SavePlan; readonly item: string; readonly files: FilesInSave },
) {
  if (plan._tag === "Item") {
    yield* saveItem(tree, plan.to, { id: item, files, kind: plan.kind });

    return { item };
  }

  const { details, into: folderToUse, remove: removing, keepTogether: kept, opensTo: main } = plan;

  const saved = yield* saveFiles(
    tree,
    {
      ...(folderToUse && { into: folderToUse }),
      ...(removing && { remove: removing }),
      ...(kept !== undefined && { keepTogether: kept }),
      ...(main !== undefined && { opensTo: main }),
      files: Array.map(files, (file) => ({ ...file, ...details[file.position] })),
    },
    plan.agreed,
  );

  return { files: saved.files, ...(saved.folder && { item: saved.folder.id }) };
});

const refuseUnsuitable = Effect.fnUntraced(function* (
  caller: CurrentCaller["Service"],
  files: LibrarySave["files"],
) {
  const { settings } = yield* LibrarySettingsStore;
  const { maximumFileBytes: limit } = yield* SubscriptionRef.get(settings);

  for (const { path, size, sha256 } of files) {
    if (size > limit) {
      return yield* new LibraryFileTooLarge({ path, size, limit });
    }

    if (caller._tag === "Grant" && sha256 === undefined) {
      return yield* new LibraryChecksumNeeded({ path });
    }
  }

  return undefined;
});

const requireSpace = Effect.fnUntraced(function* (owner: UserId, files: LibrarySave["files"]) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`select pg_advisory_xact_lock(hashtextextended('library space',0))`;
  const incoming = files.reduce((sum, { size }) => sum + size, 0);

  const over =
    yield* sql`select 1 from users where id=${owner} and storage_allowance_bytes is not null
      and ${incoming}+(select coalesce(sum(size),0) from ${storedFiles(sql, "expected")} f
        where f.owner=${owner})>storage_allowance_bytes`;

  if (over.length > 0) {
    return yield* new LibraryAllowanceExceeded();
  }

  const [reserved] = yield* sql`select coalesce(sum(f.size),0)::float8 as bytes,
      coalesce(json_agg(json_build_object('folder',u.folder,'path',f.path,'size',f.size))
        filter (where f.size>=${resumableFileBytes}),'[]') as large
    from library_upload_files f join library_uploads u on u.id=f.upload_id
    where not f.received and f.same_as is null`.pipe(Effect.flatMap(decodeReserved));

  const storage = yield* LibraryStorage;
  let needed = incoming + reserved.bytes;

  for (const { folder, path, size } of reserved.large) {
    needed -= Math.min(size, yield* storage.offset(folder, path, "reserve"));
  }

  const { free, total } = yield* storage.space;

  if (free - needed < Math.min(total / 10, largestReserve)) {
    return yield* new LibraryFull();
  }

  return undefined;
});

const insertUpload = Effect.fnUntraced(function* (
  caller: CurrentCaller["Service"],
  tree: LibraryTree,
  { save, request, plan, files, agent }: NewSave,
  { item, token }: { readonly item: string; readonly token: string },
) {
  const sql = yield* SqlClient.SqlClient;

  const same = [...tree.versions].flatMap(([id, contents]) => {
    const version = tree.items.get(id)?.versionId;

    return contents.from === "Upload" && version ? { position: contents.position, version } : [];
  });

  yield* sql`insert into library_uploads(id,owner,item_id,plan,request,saved_by,reported_origin,
      token_hash,expires_at)
    values (${save},${caller.owner},${item},${yield* encodePlan(plan)}::jsonb,${request},
      ${grantOf(caller)},${reportedOrigin(caller, agent)}::jsonb,${hashGrant(token)},
      clock_timestamp()+${uploadsClose}::interval)`;
  yield* sql`insert into library_upload_files(upload_id,position,path,size,sha256,same_as)
    select ${save}::uuid,f.position-1,file->>'path',(file->>'size')::bigint,file->>'sha256',v.id
    from jsonb_array_elements(${JSON.stringify(files)}::jsonb) with ordinality as f(file,position)
      left join jsonb_to_recordset(${JSON.stringify(same)}::jsonb) s(position integer,version uuid)
        on s.position=f.position-1
      left join library_versions v on v.id=s.version and v.sha256=file->>'sha256'
        and v.size=(file->>'size')::bigint and not v.missing`;
});

const resume = Effect.fnUntraced(function* (
  caller: CurrentCaller["Service"],
  { save, request, plan }: NewSave,
) {
  const sql = yield* SqlClient.SqlClient;
  const grant = grantOf(caller);
  const open = { save, isItem: plan._tag === "Item" };
  yield* sql`select pg_advisory_xact_lock(hashtextextended(${save},0))`;

  const same = sql`(owner=${caller.owner} and request=${request}
    and saved_by is not distinct from ${grant}) as matches`;

  const [saved] = yield* sql`select ${same},item_id as item from library_changes
    where id=${save}`.pipe(Effect.flatMap(decodeMatches));

  const token = randomBytes(32).toString("base64url");

  const [waiting] = saved
    ? [saved]
    : yield* sql`select ${same},item_id as item from library_uploads
        where id=${save} for update`.pipe(Effect.flatMap(decodeMatches));

  if (waiting && !waiting.matches) {
    return yield* new Conflict();
  }

  if (saved) {
    return yield* readSaved(open, saved.item);
  }

  if (!waiting) {
    return null;
  }

  yield* sql`update library_uploads set token_hash=${hashGrant(token)},
    expires_at=clock_timestamp()+${uploadsClose}::interval where id=${save}`;

  return yield* readWaiting(open, uploadAddress(token));
});

const patternFor = (expected: number) =>
  `expected[-_ ]?version[^[:alnum:]]*(${expected}\\M|[[:alpha:]]|$)`;

const writtenFor = (plan: SavePlan, files: FilesInSave) => {
  if (plan._tag === "Files") {
    return { text: plan.note ?? files[0].path, pattern: librarySavePattern };
  }

  return plan.to._tag === "New"
    ? { text: plan.to.title, pattern: null }
    : { text: plan.to.item, pattern: patternFor(plan.to.expectedVersion) };
};

const deleteUpload = Effect.fnUntraced(function* (save: string) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`delete from library_uploads where id=${save}`;
});

const refusals = [
  "Denied",
  "LibraryItemMissing",
  "LibraryRefused",
  "LibraryUploadClosed",
  "LibraryVersionOutOfDate",
] as const;

const publish = Effect.fnUntraced(function* (
  { save, owner, item }: OpenSave,
  { plan, request, grant, origin }: Effect.Success<ReturnType<typeof decodeReady>>[number],
) {
  const sql = yield* SqlClient.SqlClient;

  const files = yield* sql`select position,path,same_as as "sameAs" from library_upload_files
    where upload_id=${save} order by position`.pipe(Effect.flatMap(decodeFiles));

  const tree = yield* openTree(owner);
  const target = yield* applyPlan(tree, { plan, item, files });

  yield* writeChange(tree, {
    id: save,
    kind: "save",
    request,
    grant,
    origin,
    note: plan._tag === "Files" ? plan.note : undefined,
    upload: save,
    written: writtenFor(plan, files),
    ...target,
  });
});

const publishWhenReady = Effect.fnUntraced(function* (
  open: OpenSave,
  address: string,
  file?: { readonly path: string; readonly body: string | null; readonly visible: string | null },
) {
  const sql = yield* SqlClient.SqlClient;
  const { save, item, folder } = open;

  const [locked] = yield* sql`select 1 from library_uploads
    where id=${save} and folder=${folder} for update`;

  if (locked && file) {
    yield* sql`update library_upload_files set received=true,same_as=null,body=${file.body},
        visible_text=${file.visible}
      where upload_id=${save} and path=${file.path}`;
  }

  const [found] =
    yield* sql`select plan,request,saved_by as "grant",reported_origin::text as origin,
      ${stillAllowed(sql)} as allowed,
      exists (select 1 from library_upload_files
        where upload_id=u.id and not received and same_as is null) as waiting
    from library_uploads u where id=${save} and folder=${folder}`.pipe(Effect.flatMap(decodeReady));

  if (!found) {
    yield* sql`insert into library_removals(item_id,folder) values (${item},${folder})`;
    const saved = yield* findSaved(open);

    return saved ? Result.succeed(saved) : Result.fail(new LibraryUploadClosed());
  }

  if (!found.allowed) {
    yield* deleteUpload(save);

    return Result.fail(new LibraryUploadClosed());
  }

  if (found.waiting) {
    return Result.succeed(yield* readWaiting(open, address));
  }

  const published = publish(open, found).pipe(Effect.andThen(readWaiting(open, address)));

  return yield* published.pipe(
    Effect.map(Result.succeed),
    Effect.catchTag(refusals, (error) =>
      deleteUpload(save).pipe(
        Effect.as(Result.fail(error._tag === "Denied" ? new LibraryUploadClosed() : error)),
      ),
    ),
  );
}, transaction);

const checkUnchanged = Effect.fnUntraced(function* (open: OpenSave) {
  const sql = yield* SqlClient.SqlClient;

  const same = yield* sql`select f.position,s.item_id as item,s.folder,s.path,f.size::float8 as size
    from library_upload_files f join library_stored_files s on s.version_id=f.same_as
    where f.upload_id=${open.save}`.pipe(Effect.flatMap(decodeSame), transaction);

  if (same.length === 0) {
    return false;
  }

  yield* requireLibrary;
  const storage = yield* LibraryStorage;
  const found = new Set<number>();

  for (const { position, size, ...file } of same) {
    if (!found.has(position) && (yield* storage.size(file)) === size) {
      found.add(position);
    }
  }

  const lost = same.flatMap(({ position }) => (found.has(position) ? [] : position));

  if (lost.length > 0) {
    yield* transaction(sql`update library_upload_files set same_as=null
      where upload_id=${open.save} and position=any(${lost}::integer[])`);
  }

  return true;
});

const readOpen = Effect.fnUntraced(function* (save: string) {
  const sql = yield* SqlClient.SqlClient;

  const [open] = yield* sql`select id as save,owner,item_id as item,folder,
      plan->>'_tag'='Item' as "isItem"
    from library_uploads where id=${save}`.pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(Schema.Array(Open))),
  );

  return open;
}, transaction);

const settle = Effect.fnUntraced(function* (started: SaveResult) {
  const open = started._tag === "Saved" ? undefined : yield* readOpen(started.save);

  if (started._tag === "Saved" || !open || !(yield* checkUnchanged(open))) {
    return started;
  }

  return yield* publishWhenReady(open, started.address).pipe(Effect.flatMap(Effect.fromResult));
});

const startSave = Effect.fnUntraced(
  function* (input: NewSave) {
    const { plan, files } = input;

    const project =
      plan._tag === "Item"
        ? plan.to._tag === "New" && plan.to.project
        : plan.into && "project" in plan.into && plan.into.project;

    const resumed = yield* transaction(
      Effect.gen(function* () {
        return yield* resume(yield* libraryEditor, input);
      }),
    );

    if (resumed) {
      return { progress: yield* settle(resumed), tree: null };
    }

    yield* refuseUnsuitable(yield* libraryEditor, files);
    yield* projectsReady(project || null);
    yield* claimLibrary;

    const started = yield* transaction(
      Effect.gen(function* () {
        const caller = yield* libraryEditor;
        const progress = yield* resume(caller, input);

        if (progress) {
          return { progress, tree: null };
        }

        const tree = yield* openTree(caller.owner);

        const item =
          plan._tag === "Item" && plan.to._tag === "Version" ? plan.to.item : randomUUID();

        yield* applyPlan(tree, {
          plan,
          item,
          files: Array.map(files, ({ path }, position) => ({ path, position, sameAs: null })),
        });

        yield* requireSpace(caller.owner, files);
        const token = randomBytes(32).toString("base64url");
        yield* insertUpload(caller, tree, input, { item, token });

        return {
          progress: yield* readWaiting(
            { save: input.save, isItem: plan._tag === "Item" },
            uploadAddress(token),
          ),
          tree: caller._tag === "Grant" ? tree : null,
        };
      }),
    );

    return { ...started, progress: yield* settle(started.progress) };
  },
  Effect.catchTag("LibraryUploadClosed", () => Effect.fail(new LibraryItemMissing())),
);

type NewItem = Extract<LibrarySave["to"], { _tag: "New" }>;

const isBase = ({ project, name }: TreeItem, wanted: string | null) =>
  wanted === null ? name !== null && nameKey(name) === nameKey(unsorted) : project === wanted;

const suggestPlaces = Effect.fnUntraced(
  function* (tree: LibraryTree, { title, project, folder }: NewItem) {
    const base = [...tree.items.values()].find(
      (item) => item.isFolder && item.parent === null && isBase(item, project),
    );

    if (!base) {
      return {};
    }

    const similar = yield* findSimilar(tree, { names: [title], within: base.id });

    const folders = tree
      .foldersFrom(base.id)
      .slice(1)
      .flatMap((id) =>
        tree.originals.get(id) === null || tree.keptAbove(id) ? [] : pathInside(tree, base.id, id),
      )
      .toSorted((a, b) => a.localeCompare(b));

    const reused =
      folder !== undefined && folders.some((name) => nameKey(name) === nameKey(folder));

    return {
      ...(Array.isReadonlyArrayNonEmpty(similar) && { similar }),
      ...(!reused && project !== null && Array.isReadonlyArrayNonEmpty(folders) && { folders }),
    };
  },
  transaction,
  Effect.catchTag("StorageUnavailable", () => Effect.succeed({})),
);

export const startItemSave = Effect.fn("Library.startItemSave")(function* (input: LibrarySave) {
  const { save, to, kind, files } = input;
  const request = hash(yield* encodeItemSave(input));
  const plan = SavePlan.cases.Item.make({ to, ...(kind && { kind }) });
  const { progress, tree } = yield* startSave({ save, request, plan, files });

  if (!("item" in progress)) {
    return yield* new Conflict();
  }

  if (progress._tag !== "Uploading" || !tree || to._tag !== "New") {
    return progress;
  }

  return { ...progress, ...(yield* suggestPlaces(tree, to)) };
});

const findLikely = (tree: LibraryTree, names: readonly string[]) =>
  findSimilar(tree, { names, within: null }).pipe(
    transaction,
    Effect.catchTag("StorageUnavailable", () => Effect.succeed([])),
  );

export const saveToLibrary = Effect.fn("Library.save")(function* (input: SaveToLibrary) {
  const { save, files, agreed = false, ...settings } = input;
  const caller = yield* CurrentCaller;
  const request = hash(yield* encodeFilesSave(input));

  const plan = SavePlan.cases.Files.make({
    ...settings,
    agreed: agreed || caller._tag === "Owner",
    details: files.map(({ replaces, description }) => ({
      ...(replaces && { replaces }),
      ...(description !== undefined && { description }),
    })),
  });

  const sent = Array.map(files, ({ path, size, sha256 }) => ({
    path,
    size,
    ...(sha256 !== undefined && { sha256 }),
  }));

  const { progress, tree } = yield* startSave({ save, request, plan, files: sent, agent: input });

  if ("item" in progress) {
    return yield* new Conflict();
  }

  if (progress._tag !== "Uploading" || !tree) {
    return progress;
  }

  const names = files.flatMap(({ path, replaces }) => (replaces ? [] : splitPath(path).name));
  const similar = names.length > 0 ? yield* findLikely(tree, names) : [];

  return { ...progress, ...(Array.isReadonlyArrayNonEmpty(similar) && { similar }) };
});

export const cancelSave = Effect.fn("Library.cancelSave")(function* ({
  save,
}: Pick<LibrarySave, "save">) {
  const caller = yield* libraryEditor;
  const sql = yield* SqlClient.SqlClient;
  yield* sql`delete from library_uploads where id=${save} and owner=${caller.owner}
    and saved_by is not distinct from ${grantOf(caller)}`;
}, transaction);

const openUpload = Effect.fnUntraced(function* (token: string, path: string) {
  const sql = yield* SqlClient.SqlClient;
  const { removing } = yield* ProjectStore;

  const [upload] = yield* sql`with opened as (
      update library_uploads u set expires_at=clock_timestamp()+${uploadsClose}::interval
      where token_hash=${hashGrant(token)} and expires_at>clock_timestamp() and ${stillAllowed(sql)}
      returning id,owner,item_id,folder,plan
    )
    select id as save,owner,item_id as item,folder,plan->>'_tag'='Item' as "isItem",
      exists (select 1 from library_items where id=o.item_id and trashed_at is not null) as trashed,
      (select json_build_object('size',size,'sha256',sha256,'received',received)
        from library_upload_files where upload_id=o.id and path=${path}) as file
    from opened o`.pipe(Effect.flatMap(decodeUpload));

  if (!upload || removing.has(upload.owner)) {
    return yield* new LibraryUploadClosed();
  }

  if (upload.trashed) {
    return yield* new LibraryItemMissing();
  }

  if (!upload.file) {
    return yield* new LibraryFileUnexpected();
  }

  return { ...upload, file: upload.file };
}, transaction);

const agreeOnContents = Effect.fnUntraced(function* (
  { save, folder }: OpenSave,
  path: string,
  sha256: string,
) {
  const sql = yield* SqlClient.SqlClient;

  const [agreed] = yield* sql`update library_upload_files f set sha256=coalesce(sha256,${sha256})
    from library_uploads u where u.id=${save} and u.folder=${folder} and f.upload_id=u.id
      and f.path=${path} returning sha256=${sha256} as same`;

  if (!agreed) {
    return yield* new LibraryUploadClosed();
  }

  return yield* agreed.same ? Effect.void : Effect.fail(new LibraryUploadDamaged({ path }));
}, transaction);

export const uploadOffset = Effect.fn("Library.uploadOffset")(function* (
  token: string,
  path: string,
) {
  const { file, folder } = yield* openUpload(token, path);
  yield* requireLibrary;

  if (file.received || file.size < resumableFileBytes) {
    return 0;
  }

  const size = yield* LibraryStorage.use((storage) => storage.offset(folder, path, "resume"));

  return size < file.size ? size : 0;
});

export const receiveFile = Effect.fn("Library.receiveFile")(function* <E, R>(
  {
    token,
    path,
    offset,
    prefix,
  }: {
    readonly token: string;
    readonly path: string;
    readonly offset: number;
    readonly prefix?: string;
  },
  content: Stream.Stream<Uint8Array, E, R>,
) {
  const upload = yield* openUpload(token, path);
  const { file, item, folder } = upload;
  const address = uploadAddress(token);

  if (file.received) {
    return yield* transaction(readWaiting(upload, address));
  }

  yield* requireLibrary;
  const storage = yield* LibraryStorage;
  const large = file.size >= resumableFileBytes;

  if (offset > 0 && (!large || offset >= file.size)) {
    return yield* new LibraryUploadDamaged({ path });
  }

  const kept: Uint8Array[] = [];
  const keep = keepsBody({ path, size: file.size });

  const received = yield* storage.receive(
    {
      path,
      size: file.size,
      sha256: file.sha256,
      ...(large && { partial: { folder, offset, ...(prefix && { prefix }) } }),
    },
    content.pipe(
      Stream.timeoutOrElse({
        duration: idleUpload,
        orElse: () => Stream.fail(new LibraryUploadDamaged({ path })),
      }),
      Stream.tap((chunk) =>
        Effect.sync(() => {
          if (keep) {
            kept.push(chunk);
          }
        }),
      ),
    ),
  );

  yield* agreeOnContents(upload, path, received.sha256);
  yield* received.place({ item, folder });
  const body = keep ? readableText(kept) : null;

  return yield* publishWhenReady(upload, address, {
    path,
    body,
    visible: visibleText(path, body),
  }).pipe(Effect.flatMap(Effect.fromResult));
}, Effect.scoped);
