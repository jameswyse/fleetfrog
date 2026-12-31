import { Context, Effect, Layer, Queue, Schedule, Schema, Semaphore } from "effect";
import { SqlClient } from "effect/sql";

import { UserId } from "@fleetfrog/protocol/domain/user";

import { ChangeNotices } from "../dashboard/changeNotices.ts";
import { traceDatabase } from "../hubTracing.ts";
import { outliveFailures } from "../persistence/repeatInBackground.ts";
import { eraseExpired } from "./eraseItems.ts";
import { readInstalled, requireLibrary } from "./installedLibrary.ts";
import { LibraryStorage } from "./libraryStorage.ts";

import type { LibraryUnavailable } from "@fleetfrog/protocol/library/libraryItem";

import type { AuditLog } from "../activity/auditLog.ts";
import type { StorageError } from "../persistence/storageFailure.ts";

const filesPerCheck = 500;
const checksAtOnce = 4;

const decodeRemovals = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      id: Schema.String,
      item: Schema.String,
      folder: Schema.String,
      path: Schema.NullOr(Schema.String),
      used: Schema.Boolean,
    }),
  ),
);

const decodeFiles = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      version: Schema.String,
      size: Schema.Finite,
      copies: Schema.Array(
        Schema.Struct({ item: Schema.String, folder: Schema.String, path: Schema.String }),
      ),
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

export const removeErased = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const storage = yield* LibraryStorage;

  const removals = yield* sql`select id::text as id,item_id as item,folder,path,
      exists (select 1 from library_stored_files s
        where s.folder=r.folder and (r.path is null or s.path=r.path)) as used
    from library_removals r order by r.id`.pipe(Effect.flatMap(decodeRemovals));

  for (const { id, item, folder, path, used } of removals) {
    if (!used) {
      yield* requireLibrary;
      yield* storage.remove({ item, folder, ...(path !== null && { path }) });
    }

    yield* sql`delete from library_removals where id=${id}`;
  }

  yield* storage.clearAbandoned(
    new Set(removals.flatMap(({ path, folder }) => (path === null ? folder : []))),
  );
});

const sweep = Effect.gen(function* () {
  if (!(yield* readInstalled).claimed) {
    return;
  }

  yield* requireLibrary;
  yield* eraseExpired;
  yield* removeErased;
});

type FileToCheck = Effect.Success<ReturnType<typeof decodeFiles>>[number];

const checkFiles = Effect.fnUntraced(function* (files: readonly FileToCheck[]) {
  const sql = yield* SqlClient.SqlClient;
  const storage = yield* LibraryStorage;

  const isStored = ({ size, copies }: FileToCheck) =>
    Effect.gen(function* () {
      for (const copy of copies) {
        if ((yield* storage.size(copy)) === size) {
          return true;
        }
      }

      return false;
    });

  const checked = yield* Effect.forEach(
    files,
    (file) =>
      isStored(file).pipe(Effect.map((stored) => ({ version: file.version, missing: !stored }))),
    { concurrency: checksAtOnce },
  );

  yield* requireLibrary;

  yield* tellOwners(
    yield* sql`update library_versions v set missing=c.missing
      from jsonb_to_recordset(${JSON.stringify(checked)}::jsonb) as c(version uuid,missing boolean)
        ,library_items i
      where v.id=c.version and i.id=v.item_id and v.missing<>c.missing
      returning i.owner`,
  );
});

const filesToCheck = Effect.fnUntraced(function* (after: string | null, owner: string | null) {
  const sql = yield* SqlClient.SqlClient;

  return yield* sql`select v.id as version,v.size::float8 as size,array(
        select json_build_object('item',item_id,'folder',folder,'path',path)
        from library_stored_files where version_id=v.id) as copies
    from library_versions v
    where v.path is not null ${
      owner === null
        ? sql``
        : sql`and v.missing and v.item_id in (
        select id from library_items where owner=${owner})`
    }
      ${after === null ? sql`` : sql`and v.id>${after}::uuid`}
    order by v.id limit ${filesPerCheck}`.pipe(Effect.flatMap(decodeFiles));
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
    files = yield* filesToCheck(files.at(-1)?.version ?? null, owner);
  }
});

const decodeTotals = Schema.decodeUnknownEffect(
  Schema.Tuple([Schema.Struct({ files: Schema.Int, missing: Schema.Int })]),
);

const checkEveryFile = Effect.gen(function* () {
  yield* findMissingFiles(null);
  const sql = yield* SqlClient.SqlClient;

  const [{ files, missing }] = yield* sql`select count(*)::integer as files,
      (count(*) filter (where missing))::integer as missing
    from library_versions where path is not null`.pipe(Effect.flatMap(decodeTotals));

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
        traceDatabase,
        oneAtATime.withPermits(1),
      );

      const checkAll = checkEveryFile.pipe(Effect.provideContext(context), traceDatabase);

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
