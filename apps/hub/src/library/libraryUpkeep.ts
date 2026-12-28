import { Context, Effect, Layer, Queue, Schedule, Schema, Semaphore } from "effect";
import { SqlClient } from "effect/sql";

import { UserId } from "@fleetfrog/protocol/domain/user";

import { AuditLog } from "../activity/auditLog.ts";
import { ChangeNotices } from "../dashboard/changeNotices.ts";
import { outliveFailures } from "../persistence/repeatInBackground.ts";
import { redirectArchives } from "./archivedItems.ts";
import { readInstalled, requireLibrary } from "./installedLibrary.ts";
import { LibraryStorage } from "./libraryStorage.ts";
import { keptInTrash } from "./manageLibrary.ts";

import type { LibraryUnavailable } from "@fleetfrog/protocol/library/libraryItem";

import type { StorageError } from "../persistence/storageFailure.ts";

const filesPerCheck = 500;
const checksAtOnce = 4;

const decodeRemovals = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ item: Schema.String, folder: Schema.String })),
);

const decodeFiles = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      save: Schema.String,
      position: Schema.Int,
      item: Schema.String,
      folder: Schema.String,
      path: Schema.String,
      size: Schema.Finite,
    }),
  ),
);

const decodeDue = Schema.decodeUnknownEffect(Schema.Array(Schema.Struct({ id: Schema.String })));

const decodeErased = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      owner: UserId,
      name: Schema.String,
      version: Schema.NullOr(Schema.Int),
    }),
  ),
);

const decodeOwners = Schema.decodeUnknownEffect(Schema.Array(Schema.Struct({ owner: UserId })));

const tellOwners = Effect.fnUntraced(function* (changed: ReadonlyArray<unknown>) {
  const owners = yield* decodeOwners(changed);
  const notices = yield* ChangeNotices;

  yield* Effect.forEach(
    new Set(owners.map(({ owner }) => owner)),
    (owner) => notices.publish(owner, ["saves"]),
    { discard: true },
  );
});

const eraseExpired = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const expired = sql`trashed_at<clock_timestamp()-${keptInTrash}::interval`;

  const due = yield* sql`select id from library_items where ${expired} order by id for update`.pipe(
    Effect.flatMap(decodeDue),
    Effect.map((items) => items.map(({ id }) => id)),
  );

  yield* redirectArchives(due);

  const items = yield* sql`delete from library_items where id=any(${due}::uuid[])
    returning owner,title as name,null as version`;

  const versions = yield* sql`with expired as (
      delete from library_versions where ${expired} returning item_id,number
    )
    select i.owner,i.title as name,expired.number as version from library_items i join expired on expired.item_id=i.id`;

  const audit = yield* AuditLog;
  const erased = yield* decodeErased([...items, ...versions]);

  for (const { owner, name, version } of erased) {
    yield* audit.recordForOwner({
      owner,
      by: null,
      event: { _tag: "LibraryExpired" },
      detail: { name, ...(version !== null && { version }) },
    });
  }

  yield* sql`with abandoned as (
      delete from library_versions where number is null and expires_at<clock_timestamp()
      returning item_id
    )
    delete from library_items i using abandoned a where i.id=a.item_id and i.last_version=0`;

  return erased;
});

const removeErased = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const storage = yield* LibraryStorage;

  const removals = yield* sql`select item_id as item,folder from library_removals`.pipe(
    Effect.flatMap(decodeRemovals),
  );

  for (const removal of removals) {
    yield* requireLibrary;
    yield* storage.remove(removal);
    yield* sql`delete from library_removals where folder=${removal.folder}`;
  }

  yield* storage.clearAbandoned(new Set(removals.map(({ folder }) => folder)));
});

const sweep = Effect.gen(function* () {
  if (!(yield* readInstalled).claimed) {
    return;
  }

  yield* requireLibrary;
  yield* tellOwners(yield* SqlClient.SqlClient.use((sql) => sql.withTransaction(eraseExpired)));
  yield* removeErased;
});

type FileToCheck = Effect.Success<ReturnType<typeof decodeFiles>>[number];

const checkFiles = Effect.fnUntraced(function* (files: readonly FileToCheck[]) {
  const sql = yield* SqlClient.SqlClient;
  const storage = yield* LibraryStorage;

  const checked = yield* Effect.forEach(
    files,
    ({ save, position, size, ...file }) =>
      storage
        .size(file)
        .pipe(Effect.map((actual) => ({ save, position, missing: actual !== size }))),
    { concurrency: checksAtOnce },
  );

  yield* requireLibrary;

  yield* tellOwners(
    yield* sql`update library_files f set missing=c.missing
      from jsonb_to_recordset(${JSON.stringify(checked)}::jsonb)
          as c(save uuid,position integer,missing boolean)
        join library_versions v on v.save_id=c.save
        join library_items i on i.id=v.item_id
      where f.save_id=c.save and f.position=c.position and f.missing<>c.missing
      returning i.owner`,
  );
});

const filesToCheck = Effect.fnUntraced(function* (
  after: Pick<FileToCheck, "save" | "position"> | null,
  owner: string | null,
) {
  const sql = yield* SqlClient.SqlClient;

  return yield* sql`select f.save_id as save,f.position,v.item_id as item,v.folder,f.path,
      f.size::float8 as size
    from library_files f join library_versions v using(save_id)
      join library_items i on i.id=v.item_id
    where v.number is not null ${owner === null ? sql`` : sql`and i.owner=${owner} and f.missing`}
      ${after ? sql`and (f.save_id,f.position)>(${after.save}::uuid,${after.position})` : sql``}
    order by f.save_id,f.position limit ${filesPerCheck}`.pipe(Effect.flatMap(decodeFiles));
});

export const findMissingFiles = Effect.fn("Library.findMissingFiles")(function* (
  owner: string | null,
) {
  if (!(yield* readInstalled).claimed) {
    return;
  }

  yield* requireLibrary;
  let files = yield* filesToCheck(null, owner);

  while (files.length > 0) {
    yield* checkFiles(files);
    files = yield* filesToCheck(files.at(-1) ?? null, owner);
  }
});

const decodeTotals = Schema.decodeUnknownEffect(
  Schema.Tuple([Schema.Struct({ files: Schema.Int, missing: Schema.Int })]),
);

const checkEveryFile = Effect.gen(function* () {
  yield* findMissingFiles(null);
  const sql = yield* SqlClient.SqlClient;

  const [{ files, missing }] = yield* sql`select count(*)::integer as files,
      (count(*) filter (where f.missing))::integer as missing
    from library_files f join library_versions v using(save_id) where v.number is not null`.pipe(
    Effect.flatMap(decodeTotals),
  );

  if (missing > 0) {
    yield* Effect.logWarning(`${missing} of the Library's ${files} files are missing.`);
  }
});

export class LibraryUpkeep extends Context.Service<
  LibraryUpkeep,
  {
    readonly sweep: Effect.Effect<void, StorageError | LibraryUnavailable>;
    readonly sweepSoon: Effect.Effect<void>;
    readonly checkFiles: Effect.Effect<void, StorageError | LibraryUnavailable>;
  }
>()("fleetfrog/LibraryUpkeep") {
  static readonly layer = Layer.effect(
    LibraryUpkeep,
    Effect.gen(function* () {
      const context = yield* Effect.context<
        SqlClient.SqlClient | LibraryStorage | ChangeNotices | AuditLog
      >();

      const oneAtATime = yield* Semaphore.make(1);
      const requests = yield* Queue.sliding<void>(1);

      const sweepOnce = sweep.pipe(
        Effect.provideContext(context),
        Effect.withTracerEnabled(false),
        oneAtATime.withPermits(1),
      );

      const checkAll = checkEveryFile.pipe(
        Effect.provideContext(context),
        Effect.withTracerEnabled(false),
      );

      const inBackground = <R>(
        effect: Effect.Effect<void, StorageError | LibraryUnavailable, R>,
        task: string,
      ) =>
        outliveFailures(
          effect.pipe(
            Effect.catchTag("LibraryUnavailable", ({ reason }) =>
              Effect.logWarning("The Library's files aren't available.").pipe(
                Effect.annotateLogs({ reason }),
              ),
            ),
          ),
          task,
        );

      yield* inBackground(sweepOnce, "Removing the Library's old files").pipe(
        Effect.andThen(Queue.take(requests).pipe(Effect.timeoutOption("1 hour"))),
        Effect.forever,
        Effect.forkScoped,
      );

      yield* inBackground(checkAll, "Checking the Library's files").pipe(
        Effect.repeat(Schedule.spaced("1 day")),
        Effect.forkScoped,
      );

      return LibraryUpkeep.of({
        sweep: sweepOnce,
        checkFiles: checkAll,
        sweepSoon: Queue.offer(requests, undefined).pipe(Effect.asVoid),
      });
    }),
  );
}
