import { Effect } from "effect";

import { readCallCounts } from "./readCallCounts.ts";
import { readTurnCounts } from "./readTurnCounts.ts";

import type { ActivityRead } from "@fleetfrog/protocol/domain/activityReport";

import type { HistoryReader } from "../visibleHistory.ts";

export const readActivity = Effect.fnUntraced(function* (
  reader: HistoryReader,
  read: ActivityRead,
) {
  return read.count === "calls"
    ? yield* readCallCounts(reader, read)
    : yield* readTurnCounts(reader, read);
});
