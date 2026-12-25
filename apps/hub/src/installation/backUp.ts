import { Console, Effect, FileSystem, Option } from "effect";

import { readBackupKey } from "../backups/backupKeyFile.ts";
import { databaseMigration } from "../persistence/migrationHistory.ts";
import { isWholeArchive, prepareArchive } from "./archive.ts";
import { runTool } from "./databaseBackup.ts";
import { InstallationFailure } from "./installationFailure.ts";

export const backUp = Effect.gen(function* () {
  if (process.stdout.isTTY) {
    return yield* new InstallationFailure({
      message:
        "The backup goes to standard output. Send it to a file:\n  docker compose exec -T hub fleetfrog-hub backup > fleetfrog.tar",
    });
  }

  const migration = yield* databaseMigration;

  if (migration === null) {
    return yield* new InstallationFailure({
      message: "Nothing was backed up, because this installation is empty.",
    });
  }

  const fs = yield* FileSystem.FileSystem;
  const directory = yield* fs.makeTempDirectoryScoped({ prefix: "fleetfrog-backup-" });

  yield* Console.error("Saving the database…");
  const key = yield* readBackupKey;

  const { hasFiles, write } = yield* prepareArchive(directory, {
    migration,
    ...(Option.isSome(key) && { backupKey: key.value.secret }),
  });

  yield* Console.error(hasFiles ? "Saving the Library's files…" : "The Library has no files.");

  if (!isWholeArchive(yield* runTool(write("inherit")))) {
    return yield* new InstallationFailure({
      message: "The backup is incomplete. Delete it, then try again.",
    });
  }

  return yield* Console.error(
    "Backup finished. It holds everyone's data and the key to every machine's connection, so keep it private.",
  );
}).pipe(Effect.scoped, Effect.withSpan("Installation.backUp"));
