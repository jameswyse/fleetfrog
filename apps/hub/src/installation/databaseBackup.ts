import { randomUUID } from "node:crypto";
import path from "node:path";

import { DateTime, Effect, FileSystem, Redacted, Schema, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { databaseLogin } from "../persistence/databaseLogin.ts";
import { InstallationFailure } from "./installationFailure.ts";

const DetailsFile = Schema.fromJsonString(
  Schema.toCodecJson(
    Schema.Struct({
      takenAt: Schema.DateTimeUtc,
      migration: Schema.Int,
      backupKey: Schema.optionalKey(Schema.String),
    }),
  ),
);
export type BackupDetails = typeof DetailsFile.Type;

const encodeDetails = Schema.encodeEffect(DetailsFile);
const decodeDetails = Schema.decodeUnknownEffect(DetailsFile);

export const detailsFile = "backup.json";
export const dumpFile = "database.dump";

export const connection = Effect.fnUntraced(function* (database?: string) {
  const { url, password } = yield* databaseLogin;
  const address = new URL(Redacted.value(url));
  const inAddress = Redacted.make(decodeURIComponent(address.password));
  address.password = "";

  if (database !== undefined) {
    address.searchParams.delete("dbname");
    address.pathname = "/" + database;
  }

  return { address: address.href, environment: { PGPASSWORD: password ?? inAddress } };
});

export const runTool = Effect.fnUntraced(function* (command: ChildProcess.Command) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

  return yield* spawner.exitCode(command);
});

export const syncPath = Effect.fnUntraced(function* (file: string) {
  const fs = yield* FileSystem.FileSystem;
  yield* (yield* fs.open(file)).sync;
}, Effect.scoped);

export const publishFile = Effect.fnUntraced(function* (file: string, content: string) {
  const fs = yield* FileSystem.FileSystem;
  yield* fs.writeFileString(file + ".partial", content);
  yield* syncPath(file + ".partial");
  yield* fs.rename(file + ".partial", file);
  yield* syncPath(path.dirname(file));
});

export const writeDetails = Effect.fnUntraced(function* (
  directory: string,
  details: BackupDetails,
) {
  yield* publishFile(path.join(directory, detailsFile), yield* encodeDetails(details));
});

export const dumpDatabase = Effect.fn("Installation.dumpDatabase")(function* (
  directory: string,
  options: { readonly clone?: string; readonly upgrade: boolean },
) {
  const fs = yield* FileSystem.FileSystem;
  const { address, environment } = yield* connection(options.clone);
  const file = path.join(directory, dumpFile);
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const partial = options.clone ? file + ".partial-" + randomUUID() : file + ".partial";

  if (options.clone) {
    for (const name of yield* fs.readDirectory(directory)) {
      if (name.startsWith(dumpFile + ".partial-")) {
        yield* fs.remove(path.join(directory, name), { force: true });
      }
    }
  }

  yield* Effect.addFinalizer(() => Effect.ignore(fs.remove(partial, { force: true })));

  const dump = yield* spawner.spawn(
    ChildProcess.make(
      options.clone ? "nice" : "pg_dump",
      [
        ...(options.clone ? ["-n", "19", "pg_dump"] : []),
        "--format=custom",
        options.upgrade ? "--compress=zstd:1" : "--compress=zstd",
        "--schema=hub",
        "--schema=runner",
        `--file=${partial}`,
        `--dbname=${address}`,
      ],
      {
        env: { ...environment, LC_ALL: "C" },
        extendEnv: true,
        stdout: "ignore",
        stderr: options.upgrade ? "pipe" : "inherit",
      },
    ),
  );

  const errors = options.upgrade
    ? yield* dump.stderr.pipe(Stream.decodeText, Stream.mkString)
    : undefined;

  if ((yield* dump.exitCode) !== 0) {
    return yield* new InstallationFailure({
      message: "Couldn't save a copy of the database.",
      cause: errors,
    });
  }

  if (options.upgrade) {
    yield* syncPath(partial);
  }

  return yield* fs.rename(partial, file);
}, Effect.scoped);

export const saveDatabase = Effect.fn("Installation.saveDatabase")(function* (
  directory: string,
  details: Omit<BackupDetails, "takenAt">,
) {
  const takenAt = yield* DateTime.now;
  yield* dumpDatabase(directory, { upgrade: false });
  const fs = yield* FileSystem.FileSystem;
  yield* fs.writeFileString(
    path.join(directory, detailsFile),
    yield* encodeDetails({ ...details, takenAt }),
  );
});

export const readDetails = Effect.fnUntraced(function* (directory: string) {
  const fs = yield* FileSystem.FileSystem;

  return yield* fs
    .readFileString(path.join(directory, detailsFile))
    .pipe(Effect.flatMap(decodeDetails));
});

const beforeRestoring = `begin;
set local client_connection_check_interval = '10s';
set local tcp_keepalives_idle = 10;
set local tcp_keepalives_interval = 10;
set local tcp_user_timeout = '30s';
set local client_min_messages = warning;
set local maintenance_work_mem = '256MB';
set local max_parallel_maintenance_workers = 4;
drop schema if exists hub, runner cascade;
create extension if not exists pg_trgm with schema public;`;

const beforeIndexes = String.raw`\warn Rebuilding the indexes. For a large database, this takes the longest…`;

const forgetTheBackupInProgress = `do $$
begin
  if to_regclass('hub.backup_runs') is not null then
    delete from hub.backup_runs where ended_at is null;
  end if;
end
$$;`;

const keepTheReposTrash = `do $$
begin
  if exists (select from information_schema.columns
    where table_schema = 'hub' and table_name = 'settings' and column_name = 'automation_json') then
    update hub.settings
      set automation_json = (automation_json::jsonb || '{"emptyTrashDays":null}')::text
      where automation_json::jsonb ? 'emptyTrashDays';
  end if;
end
$$;`;

export const forgetDisconnectedDevices = `do $$
begin
  if to_regclass('hub.disconnected_devices') is not null then
    delete from hub.disconnected_devices;
  end if;
end
$$;`;

const afterRestoring = `delete from hub.dashboard_sessions;
${forgetDisconnectedDevices}
${forgetTheBackupInProgress}
${keepTheReposTrash}
update hub.settings set auth_json = (auth_json::jsonb - 'setUpCode')::text;
update hub.library_items set trashed_at = clock_timestamp() where trashed_at is not null;
update hub.library_versions set trashed_at = clock_timestamp() where trashed_at is not null;
analyze;
commit;`;

const restoreInOneTransaction = `restored() {
  pg_restore --no-owner --no-privileges --file=- "$@" "$DUMP"
}
{
  echo "$BEFORE" &&
  restored --section=pre-data --section=data &&
  printf '%s\\n' "$BEFORE_INDEXES" &&
  restored --section=post-data &&
  echo "$AFTER"
} | psql --no-psqlrc --quiet --set=ON_ERROR_STOP=1 --dbname="$DATABASE" > /dev/null`;

export const restoreDatabase = Effect.fn("Installation.restoreDatabase")(function* (
  directory: string,
) {
  const { address, environment } = yield* connection();

  return yield* runTool(
    ChildProcess.make("bash", ["-o", "pipefail", "-c", restoreInOneTransaction], {
      env: {
        ...environment,
        DATABASE: address,
        DUMP: path.join(directory, dumpFile),
        BEFORE: beforeRestoring,
        BEFORE_INDEXES: beforeIndexes,
        AFTER: afterRestoring,
      },
      extendEnv: true,
      stderr: "inherit",
    }),
  ).pipe(
    Effect.filterOrFail(
      (exitCode) => exitCode === 0,
      () =>
        new InstallationFailure({
          message: "Couldn't restore the database, so it stays as it was. The reason is above.",
        }),
    ),
    Effect.asVoid,
  );
});
