import { Duration, Schema } from "effect";

import { Amount } from "./count.ts";
import { Disk } from "./disk.ts";
import { NetworkSpeed, Share } from "./machine.ts";

export const ReadingRange = Schema.Literals(["hour", "day", "week"]);
export type ReadingRange = typeof ReadingRange.Type;

export const readingRanges = {
  hour: { length: Duration.hours(1), step: Duration.minutes(1) },
  day: { length: Duration.days(1), step: Duration.minutes(10) },
  week: { length: Duration.days(7), step: Duration.hours(1) },
} satisfies Record<ReadingRange, { length: Duration.Duration; step: Duration.Duration }>;

export const MachineReading = Schema.Struct({
  at: Schema.DateTimeUtc,
  cpu: Schema.NullOr(Share),
  memory: Schema.NullOr(Share),
  gpu: Schema.NullOr(Share),
  network: Schema.NullOr(NetworkSpeed),
  cpuCelsius: Schema.NullOr(Schema.Finite),
});
export type MachineReading = typeof MachineReading.Type;

export const MachineReadings = Schema.Struct({
  until: Schema.DateTimeUtc,
  readings: Schema.Array(MachineReading),
});
export type MachineReadings = typeof MachineReadings.Type;

export const DiskReadings = Schema.Struct({
  name: Disk.fields.name,
  readings: Schema.Array(Schema.Struct({ at: Schema.DateTimeUtc, usedBytes: Amount })),
});
export type DiskReadings = typeof DiskReadings.Type;
