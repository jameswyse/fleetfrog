import { Context, Effect, Layer, Queue, Schedule, Schema, Semaphore } from "effect";
import { SqlClient } from "effect/sql";

import { rpcStorage, type StorageError } from "../persistence/storageFailure.ts";
import { readInstalled, requireLibrary } from "./installedLibrary.ts";
import { LibraryStorage } from "./libraryStorage.ts";
import { keptInTrash } from "./manageLibrary.ts";

import type { LibraryUnavailable } from "@fleetfrog/protocol/library/libraryItem";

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

const startAgainAfterRestore = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`update library_items set trashed_at=clock_timestamp() where trashed_at is not null`;
  yield* sql`update library_versions set trashed_at=clock_timestamp() where trashed_at is not null`;
  yield* sql`delete from library_versions where number is null`;
  yield* sql`delete from library_items where last_version=0`;
  yield* sql`delete from library_removals`;
  yield* Effect.logWarning(
    "The Library's files are newer than the database, so nothing in the trash will be erased for another 30 days.",
  );
});

const eraseExpired = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const expired = sql`trashed_at<clock_timestamp()-${keptInTrash}::interval`;
  yield* sql`delete from library_items where ${expired}`;
  yield* sql`delete from library_versions where ${expired}`;
  yield* sql`with abandoned as (
      delete from library_versions where number is null and expires_at<clock_timestamp()
      returning item_id
    )
    delete from library_items i using abandoned a where i.id=a.item_id and i.last_version=0`;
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

  yield* storage.clearAbandoned;
});

const sweep = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const storage = yield* LibraryStorage;
  const installed = yield* readInstalled;

  if (!installed.claimed) {
    return;
  }

  yield* requireLibrary;
  const noted = Number(yield* storage.readNote("sweep"));
  const restored = noted > installed.sweeps;
  const next = Math.max(noted, installed.sweeps) + 1;

  yield* sql.withTransaction(
    Effect.gen(function* () {
      if (restored) {
        yield* startAgainAfterRestore;
      }

      yield* eraseExpired;
      yield* sql`update library_storage set sweeps=${next} where id=1`;
    }),
  );

  yield* removeErased;
  yield* storage.writeNote("sweep", String(next));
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

  yield* sql`update library_files f set missing=c.missing
    from jsonb_to_recordset(${JSON.stringify(checked)}::jsonb)
      as c(save uuid,position integer,missing boolean)
    where f.save_id=c.save and f.position=c.position and f.missing<>c.missing`;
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
  } else if (files > 0) {
    yield* Effect.logInfo(`None of the Library's ${files} files are missing.`);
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
      const context = yield* Effect.context<SqlClient.SqlClient | LibraryStorage>();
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

      const inBackground = <R>(effect: Effect.Effect<void, StorageError | LibraryUnavailable, R>) =>
        effect.pipe(
          rpcStorage,
          Effect.catchTags({
            StorageUnavailable: () => Effect.void,
            LibraryUnavailable: ({ reason }) =>
              Effect.logWarning("The Library's files aren't available.").pipe(
                Effect.annotateLogs({ reason }),
              ),
          }),
        );

      yield* inBackground(sweepOnce).pipe(
        Effect.andThen(Queue.take(requests).pipe(Effect.timeoutOption("1 hour"))),
        Effect.forever,
        Effect.forkScoped,
      );

      yield* inBackground(checkAll).pipe(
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
