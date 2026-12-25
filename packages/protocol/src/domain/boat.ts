import { Schema } from "effect";

import { MachineGroupId } from "./machineGroup.ts";

export const BoatKey = Schema.Trim.check(
  Schema.isPattern(/^(boat|box)_\S+$/, { expected: "a Boat API key" }),
);

const sandboxFields = {
  id: Schema.String,
  name: Schema.String,
  vcpus: Schema.Finite,
  memoryBytes: Schema.Finite,
  startedWith: Schema.NullOr(Schema.String),
  ranSecondsThisMonth: Schema.Finite,
  dollarsThisMonth: Schema.Finite,
};

export const SandboxUsage = Schema.Struct({
  cpuShare: Schema.Finite,
  memoryShare: Schema.Finite,
  disk: Schema.NullOr(Schema.Struct({ share: Schema.Finite, totalBytes: Schema.Finite })),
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

export const EndedSandbox = Schema.Struct({
  ...sandboxFields,
  endedAt: Schema.DateTimeUtc,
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
