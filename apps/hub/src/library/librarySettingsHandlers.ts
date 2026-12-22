import { Effect } from "effect";

import { LibrarySettingsRpcs } from "@fleetfrog/protocol/dashboard/rpcs";

const unfinished = () => Effect.die(new Error("The Library isn't built yet."));

export const LibrarySettingsHandlers = LibrarySettingsRpcs.toLayer({
  ReadLibraryUsage: unfinished,
  SetLibrarySettings: unfinished,
});
