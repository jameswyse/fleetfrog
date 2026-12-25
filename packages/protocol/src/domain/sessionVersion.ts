import { Schema } from "effect";

import { HistoryTool } from "./history.ts";
import { MachineId } from "./machine.ts";

export const SessionVersion = Schema.Struct({
  machine: MachineId,
  tool: HistoryTool,
  version: Schema.String,
  seenAt: Schema.DateTimeUtcFromString,
});
export type SessionVersion = typeof SessionVersion.Type;
