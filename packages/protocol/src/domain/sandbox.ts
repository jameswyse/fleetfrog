import { Schema } from "effect";

import { MachineGroupId } from "./machineGroup.ts";
import { RunningJob } from "./runnerPrices.ts";

export const SandboxProvider = Schema.Literals(["boat", "exeDev", "fly"]);
export type SandboxProvider = typeof SandboxProvider.Type;

export const sandboxProviderNames = {
  boat: "Boat",
  exeDev: "exe.dev",
  fly: "Fly.io",
} satisfies Record<SandboxProvider, string>;

export const BoatKey = Schema.Trim.check(
  Schema.isPattern(/^(boat|box)_\S+$/, { expected: "a Boat API key" }),
);

export const ExeDevToken = Schema.Trim.check(
  Schema.isPattern(/^exe\d+\.\S+$/, { expected: "an exe.dev API token" }),
);

export const FlyToken = Schema.Trim.check(
  Schema.isPattern(/^fm2_\S+$/, { expected: "a Fly.io Sprites token" }),
);

export const NewSandboxConnection = Schema.Union([
  Schema.Struct({ provider: Schema.Literal("boat"), key: BoatKey }),
  Schema.Struct({ provider: Schema.Literal("exeDev"), key: ExeDevToken }),
  Schema.Struct({ provider: Schema.Literal("fly"), key: FlyToken }),
]);

const SandboxDisk = Schema.Struct({ share: Schema.Finite, totalBytes: Schema.Finite });

const sandboxFields = {
  id: Schema.String,
  name: Schema.String,
  vcpus: Schema.NullOr(Schema.Finite),
  memoryBytes: Schema.NullOr(Schema.Finite),
  createdBy: Schema.optionalKey(Schema.String),
  startedWith: Schema.NullOr(Schema.String),
  ciRunner: Schema.optionalKey(Schema.Boolean),
  diskLimitBytes: Schema.optionalKey(Schema.Finite),
  dollarsThisMonth: Schema.NullOr(Schema.Finite),
};

export const SandboxUsage = Schema.Struct({
  cpuShare: Schema.Finite,
  memoryShare: Schema.Finite,
});
export type SandboxUsage = typeof SandboxUsage.Type;

export const AwakeSandbox = Schema.Struct({
  ...sandboxFields,
  awakeSince: Schema.NullOr(Schema.DateTimeUtc),
  stops: Schema.NullOr(Schema.TaggedUnion({ At: { time: Schema.DateTimeUtc }, OnlyWhenAsked: {} })),
  dollarsPerHour: Schema.NullOr(Schema.Finite),
  usage: Schema.NullOr(SandboxUsage),
  disk: Schema.NullOr(SandboxDisk),
});
export type AwakeSandbox = typeof AwakeSandbox.Type;

export const NotAwakeSandbox = Schema.Struct({ ...sandboxFields, state: Schema.String });
export type NotAwakeSandbox = typeof NotAwakeSandbox.Type;

export const SandboxLifetime = Schema.Struct({
  ranSeconds: Schema.Finite,
  peakCpuShare: Schema.NullOr(Schema.Finite),
  peakMemoryShare: Schema.NullOr(Schema.Finite),
});
export type SandboxLifetime = typeof SandboxLifetime.Type;

export const EndedSandbox = Schema.Struct({
  ...sandboxFields,
  endedAt: Schema.DateTimeUtc,
  estimatedEnd: Schema.optionalKey(Schema.Boolean),
  lifetime: Schema.NullOr(SandboxLifetime),
  disk: Schema.NullOr(SandboxDisk),
});
export type EndedSandbox = typeof EndedSandbox.Type;

export const SandboxReading = Schema.Struct({
  readAt: Schema.DateTimeUtc,
  awake: Schema.Array(AwakeSandbox),
  notAwake: Schema.Array(NotAwakeSandbox),
  ended: Schema.Array(EndedSandbox),
  thisMonth: Schema.NullOr(Schema.Struct({ since: Schema.DateTimeUtc, dollars: Schema.Finite })),
});
export type SandboxReading = typeof SandboxReading.Type;

export const ConnectedSandboxProvider = Schema.Struct({
  provider: SandboxProvider,
  reading: Schema.NullOr(SandboxReading),
  failure: Schema.NullOr(Schema.String),
});
export type ConnectedSandboxProvider = typeof ConnectedSandboxProvider.Type;

export const CloudSandboxesStatus = Schema.Struct({
  jobs: Schema.optionalKey(Schema.Array(RunningJob)),
  actionsCost: Schema.optionalKey(
    Schema.Struct({
      since: Schema.DateTimeUtc,
      dollars: Schema.Finite,
      partial: Schema.Boolean,
    }),
  ),
  connected: Schema.Array(ConnectedSandboxProvider),
  before: Schema.NullOr(MachineGroupId),
});
export type CloudSandboxesStatus = typeof CloudSandboxesStatus.Type;
