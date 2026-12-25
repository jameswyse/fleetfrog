import { Schema } from "effect";

import { MachineGroupId } from "./machineGroup.ts";

export const BoatKey = Schema.Trim.check(
  Schema.isPattern(/^(boat|box)_\S+$/, { expected: "a Boat API key" }),
);

const SandboxDisk = Schema.Struct({ share: Schema.Finite, totalBytes: Schema.Finite });

const sandboxFields = {
  id: Schema.String,
  name: Schema.String,
  vcpus: Schema.Finite,
  memoryBytes: Schema.Finite,
  startedWith: Schema.NullOr(Schema.String),
  dollarsThisMonth: Schema.Finite,
  disk: Schema.NullOr(SandboxDisk),
};

export const SandboxUsage = Schema.Struct({
  cpuShare: Schema.Finite,
  memoryShare: Schema.Finite,
});
export type SandboxUsage = typeof SandboxUsage.Type;

export const AwakeSandbox = Schema.Struct({
  ...sandboxFields,
  awakeSince: Schema.DateTimeUtc,
  stopsAt: Schema.NullOr(Schema.DateTimeUtc),
  dollarsPerHour: Schema.Finite,
  usage: Schema.NullOr(SandboxUsage),
});
export type AwakeSandbox = typeof AwakeSandbox.Type;

export const SandboxLifetime = Schema.Struct({
  ranSeconds: Schema.Finite,
  peakCpuShare: Schema.NullOr(Schema.Finite),
  peakMemoryShare: Schema.NullOr(Schema.Finite),
});
export type SandboxLifetime = typeof SandboxLifetime.Type;

export const EndedSandbox = Schema.Struct({
  ...sandboxFields,
  endedAt: Schema.DateTimeUtc,
  lifetime: Schema.NullOr(SandboxLifetime),
});
export type EndedSandbox = typeof EndedSandbox.Type;

export const SandboxReading = Schema.Struct({
  readAt: Schema.DateTimeUtc,
  awake: Schema.Array(AwakeSandbox),
  ended: Schema.Array(EndedSandbox),
  monthStart: Schema.DateTimeUtc,
  dollarsThisMonth: Schema.Finite,
});
export type SandboxReading = typeof SandboxReading.Type;

export const BoatStatus = Schema.Struct({
  reading: Schema.NullOr(SandboxReading),
  failure: Schema.NullOr(Schema.String),
  before: Schema.NullOr(MachineGroupId),
});
export type BoatStatus = typeof BoatStatus.Type;
