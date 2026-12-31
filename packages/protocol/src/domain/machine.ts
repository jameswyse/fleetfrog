import { Schema, Struct } from "effect";

import { replyName } from "#replyName";

import { Amount, Count } from "./count.ts";
import { Disk } from "./disk.ts";
import { ReportedList, ReportedText } from "./reported.ts";

export const MachineId = Schema.String.pipe(
  Schema.check(Schema.isUUID()),
  Schema.brand("MachineId"),
);
export type MachineId = typeof MachineId.Type;

export const Platform = Schema.Literals(["linux", "darwin", "windows"]);
export type Platform = typeof Platform.Type;

export const GithubCli = Schema.TaggedUnion({
  Available: { login: ReportedText },
  Unavailable: { reason: ReportedText },
});
export type GithubCli = typeof GithubCli.Type;

export const Share = Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 1 }));

export const MachineKind = Schema.Literals([
  "server",
  "cloud",
  "linux",
  "desktop",
  "laptop",
  "mac-mini",
  "mac-studio",
]);
export type MachineKind = typeof MachineKind.Type;

const MachineModel = Schema.Struct({
  name: ReportedText,
  detail: Schema.NullOr(ReportedText),
});

export const SystemInfo = Schema.Struct({
  os: ReportedText,
  model: Schema.NullOr(MachineModel),
  kind: Schema.NullOr(replyName(MachineKind)),
  hypervisor: Schema.NullOr(ReportedText),
  architecture: ReportedText,
  cpu: Schema.Struct({ model: ReportedText, cores: Count }),
  memoryBytes: Amount,
  bootedAt: Schema.DateTimeUtc,
  versions: Schema.Struct({
    git: Schema.NullOr(ReportedText),
    nodejs: Schema.optionalKey(ReportedText),
    pnpm: Schema.optionalKey(ReportedText),
    docker: Schema.optionalKey(ReportedText),
  }),
});
export type SystemInfo = typeof SystemInfo.Type;

export const NetworkSpeed = Schema.Struct({
  receivedBytesPerSecond: Amount,
  sentBytesPerSecond: Amount,
});
export type NetworkSpeed = typeof NetworkSpeed.Type;

export const maximumDisks = 100;

export const SystemUsage = Schema.Struct({
  cpuUsedShare: Schema.NullOr(Share),
  disks: ReportedList(Disk, maximumDisks),
  runningCodingAgents: Schema.optionalKey(Count),
  memoryUsedBytes: Schema.NullOr(Amount),
  loadAverage: Schema.optionalKey(Schema.Tuple([Schema.Finite, Schema.Finite, Schema.Finite])),
  networkSpeed: Schema.optionalKey(NetworkSpeed),
  cpuCelsius: Schema.optionalKey(Schema.Finite),
  gpuUsedShare: Schema.optionalKey(Share),
  sampledAt: Schema.DateTimeUtc,
});
export type SystemUsage = typeof SystemUsage.Type;

export const LiveUsage = SystemUsage.mapFields(
  Struct.omit(["disks", "runningCodingAgents", "sampledAt"]),
);
export type LiveUsage = typeof LiveUsage.Type;

const AgentRuntime = Schema.Literals(["node", "rust"]);

export const MachineInfo = Schema.Struct({
  hostname: ReportedText,
  prettyName: Schema.NullOr(ReportedText),
  platform: replyName(Platform),
  homeDirectory: ReportedText,
  agentVersion: ReportedText,
  agentCommit: Schema.optionalKey(ReportedText),
  agentRuntime: AgentRuntime,
  githubCli: GithubCli,
  system: Schema.NullOr(SystemInfo),
  supports: Schema.optionalKey(ReportedList(ReportedText)),
});
export type MachineInfo = typeof MachineInfo.Type;

export const ReportedMachineInfo = Schema.Struct({
  ...MachineInfo.fields,
  agentRuntime: Schema.Literal("rust"),
  system: SystemInfo,
});
export type ReportedMachineInfo = typeof ReportedMachineInfo.Type;
