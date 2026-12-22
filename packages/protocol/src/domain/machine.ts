import { Schema } from "effect";

import { Count } from "./count.ts";
import { ReportedText } from "./reported.ts";

export const MachineId = Schema.String.pipe(
  Schema.check(Schema.isUUID()),
  Schema.brand("MachineId"),
);
export type MachineId = typeof MachineId.Type;

export const Platform = Schema.Literals(["linux", "darwin"]);
export type Platform = typeof Platform.Type;

export const GithubCli = Schema.TaggedUnion({
  Available: { login: ReportedText },
  Unavailable: { reason: ReportedText },
});
export type GithubCli = typeof GithubCli.Type;

const Bytes = Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0));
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

export const MachineModel = Schema.Struct({
  name: ReportedText,
  detail: Schema.NullOr(ReportedText),
});
export type MachineModel = typeof MachineModel.Type;

export const SystemInfo = Schema.Struct({
  os: ReportedText,
  model: Schema.NullOr(MachineModel),
  kind: Schema.NullOr(MachineKind),
  hypervisor: Schema.NullOr(ReportedText),
  architecture: ReportedText,
  cpu: Schema.Struct({ model: ReportedText, cores: Count }),
  memoryBytes: Bytes,
  bootedAt: Schema.DateTimeUtc,
  versions: Schema.Struct({
    node: Schema.NullOr(ReportedText),
    git: Schema.NullOr(ReportedText),
  }),
});
export type SystemInfo = typeof SystemInfo.Type;

export const SystemUsage = Schema.Struct({
  cpuUsedShare: Schema.NullOr(Share),
  disk: Schema.NullOr(
    Schema.Struct({
      totalBytes: Bytes,
      freeBytes: Bytes,
      purgeableBytes: Bytes,
    }),
  ),
  memoryUsedBytes: Schema.NullOr(Bytes),
  loadAverage: Schema.Tuple([Schema.Finite, Schema.Finite, Schema.Finite]),
  sampledAt: Schema.DateTimeUtc,
});
export type SystemUsage = typeof SystemUsage.Type;

const AgentRuntime = Schema.Literals(["node", "rust"]);

export const MachineInfo = Schema.Struct({
  hostname: ReportedText,
  prettyName: Schema.NullOr(ReportedText),
  platform: Platform,
  homeDirectory: ReportedText,
  agentVersion: ReportedText,
  agentRuntime: AgentRuntime,
  githubCli: GithubCli,
  system: Schema.NullOr(SystemInfo),
});
export type MachineInfo = typeof MachineInfo.Type;

export const ReportedMachineInfo = Schema.Struct({
  ...MachineInfo.fields,
  agentRuntime: Schema.Literal("rust"),
  system: SystemInfo,
});
export type ReportedMachineInfo = typeof ReportedMachineInfo.Type;
