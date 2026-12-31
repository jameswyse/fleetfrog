import { Effect } from "effect";

import { CurrentCaller, Denied, LibraryRpcs } from "@fleetfrog/protocol/dashboard/clientRpcs";

import { rpcStorage } from "../persistence/storageFailure.ts";
import { eraseFromLibrary } from "./eraseItems.ts";
import { archiveItem, editItem, renameFolder, restore, trash, unarchiveItem } from "./itemEdits.ts";
import { wholeLibrary } from "./libraryAccess.ts";
import { libraryStorageByUser, readStatus, readUsage } from "./libraryBytes.ts";
import { startDownload } from "./libraryDownloads.ts";
import { findMissingFiles, LibraryUpkeep } from "./libraryUpkeep.ts";
import { cancelSave, startItemSave } from "./libraryUploads.ts";
import { readMissingFiles } from "./missingFiles.ts";
import { recordOpened } from "./openEntry.ts";
import { readCounts, readItem, readItems, readNeighbours } from "./readLibrary.ts";
import { readTrash } from "./readTrash.ts";
import { savePageStorage } from "./savePageStorage.ts";
import { savePreview } from "./savePreview.ts";
import { readContent } from "./versionFiles.ts";

const sweepSoon = LibraryUpkeep.use((upkeep) => upkeep.sweepSoon);

export const LibraryHandlers = LibraryRpcs.toLayer({
  LibraryItems: readItems,
  LibraryCounts: readCounts,
  LibraryItem: readItem,
  SavePageStorage: savePageStorage,
  ReadLibraryFile: (input) => readContent(input).pipe(rpcStorage),
  DownloadFromLibrary: (version) => startDownload(version, "1 hour"),
  ShowFromLibrary: (version) =>
    startDownload(version, "1 day").pipe(Effect.tap(recordOpened(version.item, "chat"))),
  LibraryNeighbours: readNeighbours,
  LibraryStatus: () => readStatus.pipe(rpcStorage),
  LibrarySpace: ({ all }) =>
    Effect.gen(function* () {
      if (all) {
        const caller = yield* CurrentCaller;

        if (caller.role !== "admin") {
          return yield* new Denied();
        }

        if (caller._tag === "Grant") {
          yield* caller.settings;
        }

        return yield* readUsage;
      }

      const owner = yield* wholeLibrary;

      const usage = (yield* libraryStorageByUser(owner)).get(owner);

      if (!usage) {
        return yield* new Denied();
      }

      return { ...usage, ...(yield* readStatus) };
    }).pipe(rpcStorage),
  StartLibrarySave: (input) => startItemSave(input).pipe(rpcStorage),
  CancelLibrarySave: (input) => cancelSave(input).pipe(Effect.andThen(sweepSoon)),
  EditLibraryItem: editItem,
  RenameLibraryFolder: renameFolder,
  ArchiveLibraryItem: archiveItem,
  UnarchiveLibraryItem: unarchiveItem,
  SaveLibraryPreview: savePreview,
  LibraryTrash: readTrash,
  TrashFromLibrary: trash,
  RestoreToLibrary: restore,
  EraseFromLibrary: (input) => eraseFromLibrary(input).pipe(Effect.andThen(sweepSoon)),
  MissingLibraryFiles: () =>
    Effect.gen(function* () {
      const owner = yield* wholeLibrary;
      yield* findMissingFiles(owner).pipe(
        Effect.catchTag("LibraryUnavailable", () => Effect.void),
        rpcStorage,
      );

      return yield* readMissingFiles(owner);
    }),
});
