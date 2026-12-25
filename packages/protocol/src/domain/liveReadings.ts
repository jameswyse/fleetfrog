import { Schema } from "effect";

import { LiveUsage, MachineId } from "./machine.ts";

export const LiveReading = Schema.Struct({
  machineId: MachineId,
  usage: LiveUsage,
  stopped: Schema.Boolean,
});
export type LiveReading = typeof LiveReading.Type;

export const LiveReadings = Schema.Struct({
  at: Schema.DateTimeUtc,
  changed: Schema.Array(LiveReading),
});
export type LiveReadings = typeof LiveReadings.Type;
