import { Effect } from "effect";

import { Conflict, LibraryTreeRpcs } from "@fleetfrog/protocol/dashboard/clientRpcs";

import { rpcStorage } from "../persistence/storageFailure.ts";
import { readFolder, readFolders, readRecent } from "./browseLibrary.ts";
import { readAuthors } from "./libraryAuthors.ts";
import { commentOnLibrary, readComments } from "./libraryComments.ts";
import { readHistory } from "./libraryHistory.ts";
import { saveToLibrary } from "./libraryUploads.ts";
import { markOpened, openFromLibrary } from "./openEntry.ts";
import { organizeLibrary, undoInLibrary } from "./organizeLibrary.ts";
import { searchLibrary } from "./searchLibrary.ts";

export const LibraryTreeHandlers = LibraryTreeRpcs.toLayer({
  LibraryAuthors: readAuthors,
  LibraryComments: readComments,
  CommentOnLibrary: (input) => commentOnLibrary(input),
  LibraryFolders: readFolders,
  LibraryFolder: (input) => readFolder(input),
  RecentInLibrary: readRecent,
  SearchLibrary: (input) => searchLibrary(input),
  OpenFromLibrary: (input) => openFromLibrary(input),
  MarkLibraryOpened: markOpened,
  LibraryHistory: readHistory,
  SaveToLibrary: (input) =>
    saveToLibrary(input).pipe(
      Effect.catchTag(["LibraryItemMissing", "LibraryVersionOutOfDate"], () =>
        Effect.fail(new Conflict()),
      ),
      rpcStorage,
    ),
  OrganizeLibrary: (input) => organizeLibrary(input).pipe(rpcStorage),
  UndoInLibrary: (input) => undoInLibrary(input).pipe(rpcStorage),
});
