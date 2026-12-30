import { createHash, randomBytes } from "node:crypto";

import { Duration, Effect, Result, Schema, Stream, SubscriptionRef } from "effect";
import { SqlClient, type Statement } from "effect/sql";

import { Conflict, type CurrentCaller } from "@fleetfrog/protocol/dashboard/clientRpcs";
import { UserId } from "@fleetfrog/protocol/domain/user";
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
  resumableFileBytes,
  LibraryUploadClosed,
  LibraryUploadDamaged,
  LibraryVersionOutOfDate,
} from "@fleetfrog/protocol/library/libraryItem";

import { AuditLog } from "../activity/auditLog.ts";
import { hashGrant } from "../client/clientGrants.ts";
import { ChangeNotices } from "../dashboard/changeNotices.ts";
import { reportedOrigin } from "../history/reportedOrigin.ts";
import { isoTime } from "../history/sessionHeader.ts";
import { transaction } from "../persistence/transaction.ts";
import { ProjectStore } from "../projects/projectStore.ts";
import { LibrarySettingsStore } from "../settings/librarySettingsStore.ts";
import { isArchived } from "./archivedItems.ts";
import { claimLibrary, requireLibrary } from "./installedLibrary.ts";
import { libraryEditor, projectsReady, requireProject } from "./libraryAccess.ts";
import { lockFolders, suggestFolders, resolveFolder } from "./libraryFolders.ts";
import { LibraryStorage } from "./libraryStorage.ts";
import { describeFiles, keepsBody, readableText } from "./saveContents.ts";
import { findSimilar } from "./similarItems.ts";
import { visibleText } from "./visibleText.ts";

import type { StorageError } from "../persistence/storageFailure.ts";

const uploadsClose = "24 hours";
const largestReserve = 5 * 1024 ** 3;
const idleUpload = Duration.minutes(2);

const encodeSave = Schema.encodeEffect(Schema.fromJsonString(LibrarySave));
const decodeProgress = Schema.decodeUnknownEffect(Schema.Tuple([LibrarySaveProgress]));

const decodeLatest = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ latest: Schema.Int, archived: Schema.Boolean })),
);

const decodeUpload = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      save: Schema.String,
      item: Schema.String,
      folder: Schema.String,
      owner: UserId,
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

type Upload = Effect.Success<ReturnType<typeof decodeUpload>>[number];
type OpenSave = Pick<Upload, "save" | "item" | "folder" | "owner">;

const decodeUnchanged = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      folder: Schema.String,
      previous: Schema.String,
      path: Schema.String,
      size: Schema.Finite,
    }),
  ),
);

const decodeSave = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      published: Schema.Boolean,
      allowed: Schema.Boolean,
      expected: Schema.Int,
      latest: Schema.Int,
      waiting: Schema.Boolean,
      kind: Schema.NullOr(LibraryKind),
    }),
  ),
);

const decodePaths = Schema.decodeUnknownEffect(
  Schema.Tuple([Schema.Struct({ paths: Schema.NonEmptyArray(Schema.String) })]),
);

const decodeBody = Schema.decodeUnknownEffect(
  Schema.Tuple([Schema.Struct({ body: Schema.NullOr(Schema.String) })]),
);

const latestVersion = (sql: SqlClient.SqlClient) => sql`coalesce((
  select max(number) from library_versions
  where item_id=i.id and number is not null and trashed_at is null),0)`;

const uploadAddress = (token: string) => `${libraryUploadsPath}/${token}`;

const saveProgress = Effect.fnUntraced(function* (save: string, address: string) {
  const sql = yield* SqlClient.SqlClient;

  const [progress] = yield* sql`select
      case when v.number is null then 'Uploading' else 'Saved' end as "_tag",
      v.save_id as save,v.item_id as item,v.number as version,
      ${address}::text as address,
      ${isoTime(sql, sql`v.expires_at`)} as "expiresAt",
      array(select path from library_files f where f.save_id=v.save_id and not received
        order by position) as waiting
    from library_versions v where v.save_id=${save}`.pipe(Effect.flatMap(decodeProgress));

  return progress;
});

const resumeSave = Effect.fnUntraced(function* (
  caller: CurrentCaller["Service"],
  { save }: LibrarySave,
  request: string,
) {
  const sql = yield* SqlClient.SqlClient;
  const grant = caller._tag === "Grant" ? caller.id : null;

  const [existing] = yield* sql`select v.number is null as open,
      i.owner=${caller.owner} and v.request=${request}
        and v.saved_by is not distinct from ${grant} as matches
    from library_versions v join library_items i on i.id=v.item_id
    where v.save_id=${save} for update of v`;

  if (!existing) {
    return null;
  }

  if (!existing.matches) {
    return yield* new Conflict();
  }

  const token = randomBytes(32).toString("base64url");

  if (existing.open) {
    yield* sql`update library_versions set token_hash=${hashGrant(token)},
      expires_at=clock_timestamp()+${uploadsClose}::interval where save_id=${save}`;
  }

  return yield* saveProgress(save, uploadAddress(token));
});

const createItem = Effect.fnUntraced(function* (
  { owner }: CurrentCaller["Service"],
  { title, project, folder }: Extract<LibrarySave["to"], { _tag: "New" }>,
) {
  const sql = yield* SqlClient.SqlClient;
  yield* requireProject(owner, project);
  yield* lockFolders(owner);

  const [created] = yield* sql`insert into library_items(owner,project_id,title,folder)
    values (${owner},${project},${title},${yield* resolveFolder(owner, project, folder ?? null)}) returning id`;

  return created?.id;
});

const requireLatest = Effect.fnUntraced(function* (
  { owner }: CurrentCaller["Service"],
  { item, expectedVersion }: Extract<LibrarySave["to"], { _tag: "Version" }>,
) {
  const sql = yield* SqlClient.SqlClient;

  const [found] = yield* sql`select ${latestVersion(sql)} as latest,${isArchived(sql)} as archived
    from library_items i where owner=${owner} and id=${item} and trashed_at is null
      and last_version>0 for update`.pipe(Effect.flatMap(decodeLatest));

  if (!found) {
    return yield* new LibraryItemMissing();
  }

  if (found.archived) {
    return yield* new LibraryItemMissing({ archived: true });
  }

  if (found.latest !== expectedVersion) {
    return yield* new LibraryVersionOutOfDate({ latest: found.latest });
  }

  return item;
});

const insertSave = Effect.fnUntraced(function* (
  caller: CurrentCaller["Service"],
  input: LibrarySave,
  request: string,
) {
  const sql = yield* SqlClient.SqlClient;
  const { save, to, kind, files } = input;
  const item = yield* to._tag === "New" ? createItem(caller, to) : requireLatest(caller, to);
  const token = randomBytes(32).toString("base64url");
  const version = to._tag === "Version" ? to : null;

  yield* sql`insert into library_versions
      (save_id,item_id,expected,request,new_title,kind,saved_by,reported_origin,token_hash,expires_at)
    values (${save},${item},${version?.expectedVersion ?? 0},${request},${to.title ?? null},
      ${kind ?? null},${caller._tag === "Grant" ? caller.id : null},${reportedOrigin(caller)},${hashGrant(token)},
      clock_timestamp()+${uploadsClose}::interval)`;

  yield* sql`insert into library_files(save_id,position,path,size,sha256)
    select ${save}::uuid,position-1,file->>'path',(file->>'size')::bigint,file->>'sha256'
    from jsonb_array_elements(${JSON.stringify(files)}::jsonb) with ordinality as f(file,position)`;

  return yield* saveProgress(save, uploadAddress(token));
});

const refuseUnsuitable = Effect.fnUntraced(function* (
  caller: CurrentCaller["Service"],
  { files }: LibrarySave,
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

const requireSpace = Effect.fnUntraced(function* (owner: UserId, { files }: LibrarySave) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`select pg_advisory_xact_lock(hashtextextended('library space',0))`;

  const incoming = files.reduce((sum, { size }) => sum + size, 0);

  const over =
    yield* sql`select 1 from users where id=${owner} and storage_allowance_bytes is not null
    and ${incoming} + (
      select coalesce(sum(f.size),0) from library_items i
      join library_versions v on v.item_id=i.id join library_files f using(save_id)
      where i.owner=${owner}
    ) > storage_allowance_bytes`;

  if (over.length > 0) {
    return yield* new LibraryAllowanceExceeded();
  }

  const [reserved] = yield* sql`select coalesce(sum(f.size),0)::float8 as bytes,
    coalesce(json_agg(json_build_object('folder',v.folder,'path',f.path,'size',f.size))
      filter (where f.size>=${resumableFileBytes}), '[]') as large
    from library_files f join library_versions v using(save_id)
    where v.number is null and not f.received`.pipe(
    Effect.flatMap(
      Schema.decodeUnknownEffect(
        Schema.Tuple([
          Schema.Struct({
            bytes: Schema.Finite,
            large: Schema.Array(
              Schema.Struct({ folder: Schema.String, path: Schema.String, size: Schema.Finite }),
            ),
          }),
        ]),
      ),
    ),
  );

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

const deleteSave = Effect.fnUntraced(function* (save: string) {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`with cancelled as (
      delete from library_versions where save_id=${save} and number is null returning item_id
    )
    delete from library_items i using cancelled c where i.id=c.item_id and i.last_version=0`;
});

export const cancelSave = Effect.fn("Library.cancelSave")(function* ({
  save,
}: Pick<LibrarySave, "save">) {
  const caller = yield* libraryEditor;
  const sql = yield* SqlClient.SqlClient;
  const grant = caller._tag === "Grant" ? caller.id : null;

  const [found] = yield* sql`select 1 from library_versions v join library_items i on i.id=v.item_id
    where v.save_id=${save} and i.owner=${caller.owner}
      and v.saved_by is not distinct from ${grant} for update of i`;

  if (found) {
    yield* deleteSave(save);
  }
}, transaction);

const stillAllowed = (sql: SqlClient.SqlClient) => sql`(v.saved_by is null or exists (
  select 1 from project_grants g where g.owner=i.owner and g.id=v.saved_by and g.access='edit'))`;

const openUpload = Effect.fnUntraced(function* (token: string, path: string) {
  const sql = yield* SqlClient.SqlClient;
  const { removing } = yield* ProjectStore;

  const [upload] = yield* sql`with opened as (
      update library_versions v set expires_at=clock_timestamp()+${uploadsClose}::interval
      from library_items i
      where i.id=v.item_id and v.token_hash=${hashGrant(token)} and v.expires_at>clock_timestamp()
        and ${stillAllowed(sql)}
      returning v.save_id,v.item_id,v.folder,i.owner,i.trashed_at is not null as trashed
    )
    select save_id as save,item_id as item,folder,owner,trashed,
      (select json_build_object('size',size,'sha256',sha256,'received',received)
        from library_files f where f.save_id=o.save_id and f.path=${path}) as file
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
  { folder }: Upload,
  path: string,
  sha256: string,
) {
  const sql = yield* SqlClient.SqlClient;

  const [agreed] = yield* sql`update library_files f set sha256=coalesce(sha256,${sha256})
    from library_versions v where v.save_id=f.save_id and v.folder=${folder} and path=${path}
    returning sha256=${sha256} as same`;

  if (!agreed) {
    return yield* new LibraryUploadClosed();
  }

  return yield* agreed.same ? Effect.void : Effect.fail(new LibraryUploadDamaged({ path }));
}, transaction);

const decodePublished = Schema.decodeUnknownEffect(
  Schema.Tuple([
    Schema.Struct({
      title: Schema.String,
      version: Schema.Int,
      grant: Schema.NullOr(Schema.String),
    }),
  ]),
);

const publish = Effect.fnUntraced(function* (
  { save, item, owner }: OpenSave,
  chosen: LibraryKind | null,
) {
  const sql = yield* SqlClient.SqlClient;

  const [{ paths }] = yield* sql`select array_agg(path order by position) as paths
    from library_files where save_id=${save}`.pipe(Effect.flatMap(decodePaths));

  const { kind, lead } = yield* describeFiles(paths, chosen, (position) =>
    sql`select body from library_files where save_id=${save} and position=${position}`.pipe(
      Effect.flatMap(decodeBody),
      Effect.map(([{ body }]) => body),
    ),
  );

  const [{ title, version, grant }] = yield* sql`with item as (
      update library_items i set last_version=last_version+1,title=coalesce(v.new_title,i.title)
      from library_versions v where i.id=${item} and v.save_id=${save}
      returning i.last_version,i.title
    )
    update library_versions set number=item.last_version,kind=${kind},lead=${lead},
      saved_at=clock_timestamp(),token_hash=null,expires_at=null
    from item where save_id=${save}
    returning item.title,number as version,saved_by as "grant"`.pipe(
    Effect.flatMap(decodePublished),
  );

  yield* sql`insert into library_previews(save_id,media_type,data)
    select v.save_id,p.media_type,p.data
    from library_versions v
      join library_versions old on old.item_id=v.item_id and old.number=v.expected
      join library_files f on f.save_id=v.save_id and f.position=v.lead
      join library_files was on was.save_id=old.save_id and was.position=old.lead
        and was.path=f.path and was.sha256=f.sha256
      join library_previews p on p.save_id=old.save_id
    where v.save_id=${save} on conflict do nothing`;

  yield* AuditLog.use((audit) =>
    audit.recordForOwner({
      owner,
      by: { grant },
      event: { _tag: "LibraryVersionSaved" },
      detail: { name: title, version },
    }),
  );
  yield* sql.afterCommit(ChangeNotices.use((notices) => notices.publish(owner, ["saves"])));
});

type FinishedFile = Result.Result<
  LibrarySaveProgress,
  LibraryUploadClosed | LibraryVersionOutOfDate
>;

const finishFile = Effect.fnUntraced(function* (
  upload: OpenSave,
  { path, text, address }: { path: string; text: Statement.Fragment; address: string },
): Effect.fn.Return<FinishedFile, StorageError, SqlClient.SqlClient | AuditLog | ChangeNotices> {
  const sql = yield* SqlClient.SqlClient;
  const { save, item, folder } = upload;
  yield* sql`select 1 from library_items where id=${item} for update`;
  yield* sql`update library_files f set received=true,(body,visible_text)=(${text})
    from library_versions v where v.save_id=f.save_id and v.folder=${folder} and path=${path}`;

  const [found] =
    yield* sql`select v.number is not null as published,(${stillAllowed(sql)} and i.trashed_at is null and not ${isArchived(sql)}) as allowed,v.expected,v.kind,${latestVersion(sql)} as latest,
      exists (select 1 from library_files f where f.save_id=v.save_id and not received) as waiting
    from library_versions v join library_items i on i.id=v.item_id
    where v.folder=${folder}`.pipe(Effect.flatMap(decodeSave));

  if (!found) {
    yield* sql`insert into library_removals(folder,item_id) values (${folder},${item})
      on conflict do nothing`;

    return Result.fail(new LibraryUploadClosed());
  }

  if (!found.published && !found.allowed) {
    yield* deleteSave(save);

    return Result.fail(new LibraryUploadClosed());
  }

  if (!found.published && found.latest !== found.expected) {
    yield* deleteSave(save);

    return Result.fail(new LibraryVersionOutOfDate({ latest: found.latest }));
  }

  if (!found.published && !found.waiting) {
    yield* publish(upload, found.kind);
  }

  return Result.succeed(yield* saveProgress(save, address));
}, transaction);

const findUnchanged = Effect.fnUntraced(function* (save: string) {
  const sql = yield* SqlClient.SqlClient;

  return yield* sql`select v.folder,old.folder as previous,f.path,f.size::float8 as size
    from library_versions v
      join library_versions old on old.item_id=v.item_id and old.number=v.expected
      join library_files f on f.save_id=v.save_id and not f.received
      join library_files was on was.save_id=old.save_id and was.path=f.path
        and was.sha256=f.sha256 and was.size=f.size
    where v.save_id=${save} and v.number is null order by f.position`.pipe(
    Effect.flatMap(decodeUnchanged),
  );
}, transaction);

const reuseUnchanged = Effect.fnUntraced(function* (
  { owner }: CurrentCaller["Service"],
  { save, to }: LibrarySave,
  started: LibrarySaveProgress,
) {
  if (to._tag === "New" || started._tag === "Saved") {
    return started;
  }

  yield* requireLibrary;
  const sql = yield* SqlClient.SqlClient;
  const storage = yield* LibraryStorage;
  const { item, address } = started;
  let progress: LibrarySaveProgress = started;

  for (const { folder, previous, path, size } of yield* findUnchanged(save)) {
    const copied = yield* storage.copy({ item, folder: previous, path, size }, { item, folder });

    if (copied) {
      const text = sql`select was.body,was.visible_text from library_files was
        join library_versions old on old.save_id=was.save_id
        where old.folder=${previous} and was.path=${path}`;

      const finished = yield* finishFile({ save, item, folder, owner }, { path, text, address });

      progress = yield* Effect.fromResult(finished).pipe(
        Effect.catchTag("LibraryUploadClosed", () => Effect.fail(new LibraryItemMissing())),
      );
    }
  }

  return progress;
});

export const startSave = Effect.fn("Library.startSave")(function* (input: LibrarySave) {
  const request = createHash("sha256")
    .update(yield* encodeSave(input))
    .digest("hex");

  const project = input.to._tag === "New" ? input.to.project : null;
  const sql = yield* SqlClient.SqlClient;

  const resume = Effect.gen(function* () {
    const caller = yield* libraryEditor;
    yield* sql`select pg_advisory_xact_lock(hashtextextended(${input.save},0))`;

    return { caller, progress: yield* resumeSave(caller, input, request) };
  });

  const { caller, progress } = yield* transaction(resume);

  if (progress) {
    return yield* reuseUnchanged(caller, input, progress);
  }

  yield* refuseUnsuitable(caller, input);
  yield* projectsReady(project);
  yield* claimLibrary;

  const inserted = yield* transaction(
    Effect.gen(function* () {
      const latest = yield* resume;

      if (latest.progress) {
        return latest.progress;
      }

      yield* requireSpace(latest.caller.owner, input);

      return yield* insertSave(latest.caller, input, request);
    }),
  );

  const started = yield* reuseUnchanged(caller, input, inserted);

  return caller._tag === "Grant" && input.to._tag === "New" && started._tag === "Uploading"
    ? {
        ...started,
        ...(yield* findSimilar(caller.owner, input.to)),
        ...(yield* suggestFolders(caller.owner, input.to)),
      }
    : started;
});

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
  const { file, item, folder, save } = upload;

  if (file.received) {
    return yield* transaction(saveProgress(save, uploadAddress(token)));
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
  const sql = yield* SqlClient.SqlClient;
  const body = keep ? readableText(kept) : null;

  return yield* finishFile(upload, {
    path,
    address: uploadAddress(token),
    text: sql`select ${body}::text,${visibleText(path, body)}::text`,
  }).pipe(Effect.flatMap(Effect.fromResult));
}, Effect.scoped);
