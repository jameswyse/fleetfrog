import path from "node:path";

import { Console, Effect, FileSystem, Option } from "effect";
import { ChildProcess } from "effect/process";
import { SqlClient } from "effect/sql";

import { ageKeyIn } from "../backups/ageFiles.ts";
import { saveBackupKey } from "../backups/backupKeyFile.ts";
import { startNamingAfresh } from "../backups/backupNames.ts";
import { HubConfig } from "../hubConfig.ts";
import { itemsFolder, markerFile } from "../library/folderStorage.ts";
import { LibraryStorage } from "../library/libraryStorage.ts";
import { certificateFolder } from "../pairing/agentCertificate.ts";
import { newestMigration } from "../persistence/migrationHistory.ts";
import { openArchive, type ArchiveFile } from "./archiveFile.ts";
import { detailsFile, dumpFile, readDetails, restoreDatabase, runTool } from "./databaseBackup.ts";
import { describeInstallation } from "./describeInstallation.ts";
import { InstallationFailure } from "./installationFailure.ts";
import { requireStoppedHub } from "./requireStoppedHub.ts";
import { discardRestoredCopy } from "./upgrade.ts";

const libraryFolders = Effect.map(HubConfig, ({ libraryDirectory }) => {
  const library = path.resolve(libraryDirectory);

  return {
    library,
    items: path.join(library, itemsFolder),
    restoring: path.join(library, ".fleetfrog-restoring"),
    marker: path.join(library, markerFile),
  };
});

const databaseInUse = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const [tables] = yield* sql`select to_regclass('hub.projects') is not null as created`;

  if (!tables?.created) {
    return false;
  }

  const [found] = yield* sql`select exists(select from users) or exists(select from machines)
    or exists(select from projects) as used`;

  return found?.used === true;
});

const requireEmptyInstallation = Effect.gen(function* () {
  if (yield* databaseInUse) {
    return yield* new InstallationFailure({
      message:
        "This installation already has people, machines or projects. Restore into a new installation, or add --replace to delete everything here first.",
    });
  }

  const fs = yield* FileSystem.FileSystem;
  const { library, items, marker } = yield* libraryFolders;

  if ((yield* fs.exists(marker)) || (yield* fs.exists(items))) {
    return yield* new InstallationFailure({
      message: `Nothing was restored, because ${library} already holds a Library's files. Give this installation a folder of its own, or add --replace to delete them first.`,
    });
  }

  return undefined;
});

const extract = Effect.fnUntraced(function* (directory: string, content: ArchiveFile["content"]) {
  const fs = yield* FileSystem.FileSystem;
  const { library, restoring } = yield* libraryFolders;
  const discard = fs.remove(restoring, { recursive: true, force: true });

  yield* Effect.acquireRelease(
    Effect.andThen(discard, fs.makeDirectory(restoring, { recursive: true })),
    () => Effect.ignore(discard),
  ).pipe(
    Effect.mapError(
      (cause) =>
        new InstallationFailure({
          cause,
          message: `Nothing was restored, because the hub can't write to ${library}. Make user 1000 the owner of that folder, then try again.`,
        }),
    ),
  );

  const extracted = yield* runTool(
    ChildProcess.make(
      "tar",
      [
        "--extract",
        `--directory=${directory}`,
        dumpFile,
        certificateFolder,
        detailsFile,
        `--directory=${restoring}`,
        markerFile,
        itemsFolder,
      ],
      { stdin: content, stderr: "inherit" },
    ),
  );

  if (extracted !== 0) {
    return yield* new InstallationFailure({
      message:
        "Nothing was restored, because the backup couldn't be unpacked. The reason is above.",
    });
  }

  return yield* readDetails(directory).pipe(
    Effect.mapError(
      (cause) =>
        new InstallationFailure({
          cause,
          message:
            "Nothing was restored, because the backup is incomplete or isn't a FleetFrog backup.",
        }),
    ),
  );
});

const putFilesInPlace = Effect.fnUntraced(
  function* (directory: string, key: ArchiveFile["key"]) {
    const fs = yield* FileSystem.FileSystem;
    const { dataDirectory } = yield* HubConfig;
    const { items, restoring, marker } = yield* libraryFolders;
    const installation = (yield* fs.readFileString(path.join(restoring, markerFile))).trim();

    yield* discardRestoredCopy;

    if (Option.isSome(key)) {
      yield* saveBackupKey(key.value);
    }

    yield* fs.remove(marker, { force: true });
    yield* fs.remove(items, { recursive: true, force: true });

    if (installation !== "") {
      yield* fs.rename(path.join(restoring, itemsFolder), items);
      yield* LibraryStorage.use((storage) => storage.claim(installation));
    }

    yield* fs.copy(
      path.join(directory, certificateFolder),
      path.join(dataDirectory, certificateFolder),
      { overwrite: true },
    );
  },
  Effect.mapError(
    (cause) =>
      new InstallationFailure({
        cause,
        message:
          "The database was restored, but not the Library's files or the agents' certificate. Run the same command again with --replace.",
      }),
  ),
);

export const restore = Effect.fn("Installation.restore")(function* ({
  replace,
}: {
  readonly replace: boolean;
}) {
  if (process.stdin.isTTY) {
    return yield* new InstallationFailure({
      message:
        "Give it the backup on standard input:\n  docker compose run --rm -T hub fleetfrog-hub restore < fleetfrog.tar",
    });
  }

  const fs = yield* FileSystem.FileSystem;
  yield* requireStoppedHub;

  if (!replace) {
    yield* requireEmptyInstallation;
  }

  const directory = yield* fs.makeTempDirectoryScoped({ prefix: "fleetfrog-restore-" });
  yield* Console.error("Reading the backup…");
  const archive = yield* openArchive(process.stdin);
  const details = yield* extract(directory, archive.content);

  if (details.migration > (yield* newestMigration)) {
    return yield* new InstallationFailure({
      message:
        "Nothing was restored, because the backup comes from a newer version of FleetFrog. Get the newest image with docker compose pull, then try again.",
    });
  }

  const movedKey =
    details.backupKey === undefined ? Option.none() : yield* ageKeyIn(details.backupKey);

  yield* startNamingAfresh.pipe(
    Effect.mapError(
      (cause) =>
        new InstallationFailure({
          cause,
          message: "Nothing was restored, because the hub can't write to its data folder.",
        }),
    ),
  );

  yield* Console.error("Restoring the database…");
  yield* restoreDatabase(directory);
  yield* putFilesInPlace(
    directory,
    Option.orElse(archive.key, () => movedKey),
  );

  return yield* Console.log(yield* describeInstallation(details));
}, Effect.scoped);
