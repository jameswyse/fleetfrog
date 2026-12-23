import path from "node:path";

import { Console, Effect, FileSystem } from "effect";
import { ChildProcess } from "effect/process";

import { HubConfig } from "../hubConfig.ts";
import { itemsFolder, markerFile } from "../library/folderStorage.ts";
import { readInstalled, requireLibrary } from "../library/installedLibrary.ts";
import { certificateFolder } from "../pairing/agentCertificate.ts";
import { databaseMigration } from "../persistence/migrationHistory.ts";
import { detailsFile, dumpFile, runTool, saveDatabase } from "./databaseBackup.ts";
import { InstallationFailure } from "./installationFailure.ts";

const complete = 0;
const filesChangedMeanwhile = 1;

const requireFiles = Effect.gen(function* () {
  const { claimed } = yield* readInstalled;

  if (claimed) {
    yield* requireLibrary;
  }

  return claimed;
}).pipe(
  Effect.catchTag("LibraryUnavailable", () =>
    HubConfig.use(({ libraryDirectory }) =>
      Effect.fail(
        new InstallationFailure({
          message: `Nothing was backed up, because the Library's files aren't in ${libraryDirectory}. If they're on a NAS, mount it and restart the hub.`,
        }),
      ),
    ),
  ),
);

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
  const { dataDirectory, libraryDirectory } = yield* HubConfig;
  const hasCertificate = yield* fs.exists(path.join(dataDirectory, certificateFolder));
  const directory = yield* fs.makeTempDirectoryScoped({ prefix: "fleetfrog-backup-" });

  yield* fs.makeDirectory(path.join(directory, certificateFolder), { mode: 0o700 });
  yield* fs.makeDirectory(path.join(directory, itemsFolder));
  yield* fs.writeFileString(path.join(directory, markerFile), "");

  yield* Console.error("Saving the database…");
  yield* saveDatabase(directory, migration);
  const hasFiles = yield* requireFiles;
  yield* Console.error(hasFiles ? "Saving the Library's files…" : "The Library has no files.");

  const archived = yield* runTool(
    ChildProcess.make(
      "tar",
      [
        "--create",
        "--warning=no-file-changed",
        "--warning=no-file-removed",
        `--directory=${directory}`,
        dumpFile,
        `--directory=${hasCertificate ? path.resolve(dataDirectory) : directory}`,
        certificateFolder,
        `--directory=${hasFiles ? path.resolve(libraryDirectory) : directory}`,
        markerFile,
        itemsFolder,
        `--directory=${directory}`,
        detailsFile,
      ],
      { stdout: "inherit", stderr: "inherit" },
    ),
  );

  if (archived !== complete && archived !== filesChangedMeanwhile) {
    return yield* new InstallationFailure({
      message: "The backup is incomplete. Delete it, then try again.",
    });
  }

  return yield* Console.error(
    "Backup finished. It holds everyone's data and the key to every machine's connection, so keep it private.",
  );
}).pipe(Effect.scoped, Effect.withSpan("Installation.backUp"));
