import { Effect } from "effect";

import { LibraryRpcs } from "@fleetfrog/protocol/dashboard/clientRpcs";

const unfinished = () => Effect.die(new Error("The Library isn't built yet."));

export const LibraryHandlers = LibraryRpcs.toLayer({
  LibraryItems: unfinished,
  LibraryCounts: unfinished,
  LibraryItem: unfinished,
  LibraryNeighbours: unfinished,
  LibraryStatus: unfinished,
  StartLibrarySave: unfinished,
  CancelLibrarySave: unfinished,
  EditLibraryItem: unfinished,
  SaveLibraryPreview: unfinished,
  LibraryTrash: unfinished,
  TrashFromLibrary: unfinished,
  RestoreToLibrary: unfinished,
  EraseFromLibrary: unfinished,
  MissingLibraryFiles: unfinished,
});
