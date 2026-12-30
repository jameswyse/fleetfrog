import { randomUUID } from "node:crypto";
import path from "node:path";

import { Effect, FileSystem, Predicate, Schema } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { SqlClient, type SqlConnection } from "effect/sql";

import { diagnostic } from "../hubTracing.ts";
import { connection, dumpDatabase, dumpFile, publishFile, syncPath } from "./databaseBackup.ts";

const marker = (directory: string) => path.join(directory, "clone");
const databaseName = (id: string) => "fleetfrog_upgrade_" + id.replaceAll("-", "");
const decodeId = Schema.decodeUnknownEffect(Schema.String.check(Schema.isUUID()));

export const readClone = Effect.fnUntraced(function* (directory: string) {
  const fs = yield* FileSystem.FileSystem;

  if (!(yield* fs.exists(marker(directory)))) {
    return undefined;
  }

  return databaseName(yield* decodeId(yield* fs.readFileString(marker(directory))));
});

export const logCloneCleanup = (error: unknown) =>
  Effect.logWarning(
    "Couldn't remove the temporary database. Close any connections to it and restart the hub to try again.",
    error,
  );

export const discardClone = Effect.fnUntraced(function* (
  directory: string,
  session?: SqlConnection.Connection,
) {
  const clone = yield* readClone(directory);

  if (clone !== undefined) {
    const sql = yield* SqlClient.SqlClient;
    const fs = yield* FileSystem.FileSystem;

    const reserved =
      session ??
      (yield* sql.reserve.pipe(Effect.withSpan("SQL reserve connection", diagnostic("step"))));

    yield* reserved
      .executeRaw(...sql`drop database if exists ${sql(clone)} with (force)`.compile())
      .pipe(Effect.withSpan("SQL drop upgrade copy", diagnostic("step")));
    yield* fs.remove(marker(directory));
  }
}, Effect.scoped);

const createClone = Effect.fnUntraced(function* (source: string, clone: string) {
  const sql = yield* SqlClient.SqlClient;
  const session = yield* sql.reserve;
  yield* session.executeRaw("set file_copy_method = clone", []);
  yield* session.executeRaw(
    ...sql`create database ${sql(clone)} template ${sql(source)}
      strategy file_copy allow_connections false`.compile(),
  );
  yield* session.executeRaw(...sql`revoke all on database ${sql(clone)} from public`.compile());
  yield* session.executeRaw(...sql`alter database ${sql(clone)} allow_connections true`.compile());
}, Effect.scoped);

const checkConnection = Effect.fnUntraced(function* (clone: string) {
  const { address, environment } = yield* connection(clone);
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

  const name = yield* spawner.string(
    ChildProcess.make("psql", ["-XAt", "--dbname=" + address, "-c", "select current_database()"], {
      env: environment,
      extendEnv: true,
      stderr: "inherit",
    }),
  );

  return name.trim() === clone;
});

export const cloneDatabase = Effect.fn("Installation.cloneDatabase")(function* (directory: string) {
  const sql = yield* SqlClient.SqlClient;

  const [source] = yield* sql`select current_database() as name from pg_roles
    where rolname = current_user and (rolcreatedb or rolsuper)
    and not exists (select from pg_stat_activity where datname = current_database()
      and backend_type = 'client backend' and pid <> pg_backend_pid())`;

  if (!Predicate.isString(source?.name)) {
    return false;
  }

  const id = randomUUID();
  const clone = databaseName(id);
  yield* publishFile(marker(directory), id);

  const created = yield* createClone(source.name, clone).pipe(
    Effect.andThen(checkConnection(clone)),
    Effect.catch((error) =>
      Effect.as(Effect.logWarning("Couldn't clone the database", error), false),
    ),
  );

  if (!created) {
    yield* discardClone(directory);
  }

  return created;
});

export const finishClone = Effect.fn("Installation.finishClone")(function* (directory: string) {
  const sql = yield* SqlClient.SqlClient;

  const session = yield* sql.reserve.pipe(
    Effect.withSpan("SQL reserve connection", diagnostic("step")),
  );

  const key = ["finish upgrade copy"];
  yield* Effect.acquireRelease(
    session
      .executeRaw("select pg_advisory_lock(hashtextextended($1, 0))", key)
      .pipe(Effect.withSpan("SQL advisory lock", diagnostic("step"))),
    () =>
      session
        .executeRaw("select pg_advisory_unlock(hashtextextended($1, 0))", key)
        .pipe(
          Effect.withSpan("SQL advisory unlock", diagnostic("step")),
          Effect.catch(Effect.logWarning),
        ),
    { interruptible: true },
  );

  const clone = yield* readClone(directory);

  if (clone === undefined) {
    return;
  }

  const fs = yield* FileSystem.FileSystem;

  if (!(yield* fs.exists(path.join(directory, dumpFile)))) {
    yield* dumpDatabase(directory, { upgrade: true, clone });
  }

  yield* syncPath(directory);
  yield* discardClone(directory, session).pipe(Effect.catchTag("SqlError", logCloneCleanup));
}, Effect.scoped);
