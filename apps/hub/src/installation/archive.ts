import path from "node:path";

import { Effect, FileSystem } from "effect";
import { ChildProcess } from "effect/process";

import { HubConfig } from "../hubConfig.ts";
import { itemsFolder, markerFile } from "../library/folderStorage.ts";
import { readInstalled, requireLibrary } from "../library/installedLibrary.ts";
import { certificateFolder } from "../pairing/agentCertificate.ts";
import { detailsFile, dumpFile, saveDatabase, type BackupDetails } from "./databaseBackup.ts";
import { InstallationFailure } from "./installationFailure.ts";

const complete = 0;
const filesChangedMeanwhile = 1;

export const isWholeArchive = (exitCode: number) =>
  exitCode === complete || exitCode === filesChangedMeanwhile;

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

export const prepareArchive = Effect.fn("Installation.prepareArchive")(function* (
  directory: string,
  details: Omit<BackupDetails, "takenAt">,
) {
  const fs = yield* FileSystem.FileSystem;
  const { dataDirectory, libraryDirectory } = yield* HubConfig;

  yield* fs.makeDirectory(path.join(directory, certificateFolder), { mode: 0o700 });
  yield* fs.makeDirectory(path.join(directory, itemsFolder));
  yield* fs.writeFileString(path.join(directory, markerFile), "");

  yield* saveDatabase(directory, details);
  const hasCertificate = yield* fs.exists(path.join(dataDirectory, certificateFolder));
  const hasFiles = yield* requireFiles;

  const write = (stdout: "inherit" | "pipe") =>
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
      { stdin: "ignore", stdout, stderr: "inherit" },
    );

  return { hasFiles, write };
});
