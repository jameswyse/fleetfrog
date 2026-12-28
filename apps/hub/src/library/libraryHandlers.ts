import { Effect, SubscriptionRef } from "effect";

import { LibraryRpcs } from "@fleetfrog/protocol/dashboard/clientRpcs";

import { requireOwner } from "../client/clientAuthenticationLive.ts";
import { rpcStorage } from "../persistence/storageFailure.ts";
import { LibrarySettingsStore } from "../settings/librarySettingsStore.ts";
import { archiveItem, unarchiveItem } from "./archivedItems.ts";
import { whyUnavailable } from "./installedLibrary.ts";
import { startDownload } from "./libraryDownloads.ts";
import { findMissingFiles, LibraryUpkeep } from "./libraryUpkeep.ts";
import {
  editItem,
  renameFolder,
  erase,
  readMissingFiles,
  readTrash,
  restore,
  savePreview,
  trash,
} from "./manageLibrary.ts";
import { readCounts, readItem, readItems, readNeighbours } from "./readLibrary.ts";
import { savePageStorage } from "./savePageStorage.ts";
import { cancelSave, startSave } from "./saveToLibrary.ts";
import { readContent } from "./versionFiles.ts";

export const readStatus = Effect.gen(function* () {
  const { settings } = yield* LibrarySettingsStore;

  return {
    unavailable: yield* whyUnavailable,
    ...(yield* SubscriptionRef.get(settings)),
  };
});

const sweepSoon = LibraryUpkeep.use((upkeep) => upkeep.sweepSoon);

export const LibraryHandlers = LibraryRpcs.toLayer({
  LibraryItems: readItems,
  LibraryCounts: readCounts,
  LibraryItem: readItem,
  SavePageStorage: savePageStorage,
  ReadLibraryFile: (input) => readContent(input).pipe(rpcStorage),
  DownloadFromLibrary: (version) => startDownload(version, "1 hour"),
  ShowFromLibrary: (version) => startDownload(version, "1 day"),
  LibraryNeighbours: readNeighbours,
  LibraryStatus: () => readStatus.pipe(rpcStorage),
  StartLibrarySave: (input) => startSave(input).pipe(rpcStorage),
  CancelLibrarySave: (input) => cancelSave(input).pipe(Effect.andThen(sweepSoon)),
  EditLibraryItem: editItem,
  RenameLibraryFolder: renameFolder,
  ArchiveLibraryItem: archiveItem,
  UnarchiveLibraryItem: unarchiveItem,
  SaveLibraryPreview: savePreview,
  LibraryTrash: readTrash,
  TrashFromLibrary: trash,
  RestoreToLibrary: restore,
  EraseFromLibrary: (input) => erase(input).pipe(Effect.andThen(sweepSoon)),
  MissingLibraryFiles: () =>
    Effect.gen(function* () {
      const { owner } = yield* requireOwner;
      yield* findMissingFiles(owner).pipe(
        Effect.catchTag("LibraryUnavailable", () => Effect.void),
        rpcStorage,
      );

      return yield* readMissingFiles();
    }),
});
