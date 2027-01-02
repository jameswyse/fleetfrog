import { Schema } from "effect";

import { Tier, AgentCapabilities, supportedHistoryTools } from "./action.ts";
import { AgentUpdate } from "./agentUpdate.ts";
import { AutomationSettings } from "./automation.ts";
import { Checkout } from "./checkout.ts";
import { CleanupSettings } from "./cleanup.ts";
import { CodingAgentProgram } from "./codingAgent.ts";
import { DiskFigure } from "./disk.ts";
import { PullRequestReading } from "./github.ts";
import { HistoryTool } from "./history.ts";
import { MachineId, MachineInfo, SystemUsage } from "./machine.ts";
import { MachineFeatures, MachinePurpose } from "./machineFeature.ts";
import { MachineGroup, MachineGroupId } from "./machineGroup.ts";
import { MachineIcon } from "./machineIcon.ts";
import { MachineLinks } from "./machineLink.ts";
import { SetPrices } from "./modelPrices.ts";
import { PollingSettings } from "./polling.ts";
import { ReportedText } from "./reported.ts";
import { RepositoryIdentity, RepositoryKey } from "./repositoryIdentity.ts";
import { RepositoryTotals } from "./repositoryTotals.ts";
import { SshName } from "./sshName.ts";
import { TailscaleDevice } from "./tailscale.ts";
import { RecordedTrashedCheckout } from "./trash.ts";

export const Connection = Schema.TaggedUnion({
  Online: { since: Schema.DateTimeUtc, capabilities: AgentCapabilities },
  Offline: {
    lastPermissions: Schema.optionalKey(Schema.Array(Tier)),
    lastSeenAt: Schema.NullOr(Schema.DateTimeUtc),
  },
});
export type Connection = typeof Connection.Type;

export const FolderOutcome = Schema.TaggedUnion({
  Created: {},
  AlreadyThere: {},
  Failed: { message: ReportedText },
});
export type FolderOutcome = typeof FolderOutcome.Type;

export const FolderStatus = Schema.Literals(["Folder", "Missing", "NotFolder", "Unavailable"]);
export type FolderStatus = typeof FolderStatus.Type;

export const DiscoveryRoot = Schema.Struct({
  path: Schema.String,
  resolvedPath: Schema.optionalKey(Schema.String),
  status: Schema.NullOr(FolderStatus),
});
export type DiscoveryRoot = typeof DiscoveryRoot.Type;

export const DiscoveryRootChange = Schema.Struct({
  action: Schema.Literals(["Add", "Remove", "MakeDefault"]),
  path: Schema.NonEmptyString,
});
export type DiscoveryRootChange = typeof DiscoveryRootChange.Type;

export function changeRoots(roots: readonly string[], { action, path }: DiscoveryRootChange) {
  if (action === "Add") {
    return roots.includes(path) ? roots : [...roots, path];
  }

  const others = roots.filter((root) => root !== path);

  return action === "MakeDefault" && roots.includes(path) ? [path, ...others] : others;
}

export function newRootProblem(path: string, roots: readonly string[]): string | null {
  if (path === "") {
    return "Enter a folder to add.";
  }

  if (!path.startsWith("/") && !path.startsWith("~")) {
    return "Enter a full path, or one starting with ~.";
  }

  return roots.includes(path) ? `${path} is already in the list.` : null;
}

export const SessionCollection = Schema.Struct({
  tool: HistoryTool,
  enabled: Schema.Boolean,
});
export type SessionCollection = typeof SessionCollection.Type;

export const CollectionChange = Schema.Struct({
  tool: Schema.Literals([...HistoryTool.literals, "all"]),
  enabled: Schema.Boolean,
});
export type CollectionChange = typeof CollectionChange.Type;

export function collectionTargets(
  machine: Pick<Machine, "features" | "sessionCollection">,
  { tool, enabled }: CollectionChange,
  capabilities: AgentCapabilities | undefined,
) {
  const supported =
    machine.features.sessions && capabilities?.allowedTiers.includes("sessions")
      ? supportedHistoryTools(capabilities)
      : [];

  return machine.sessionCollection.filter((current) =>
    tool === "all" ? !enabled || supported.includes(current.tool) : current.tool === tool,
  );
}

export const Machine = Schema.Struct({
  repositoryTotals: Schema.optionalKey(RepositoryTotals),
  id: MachineId,
  info: MachineInfo,
  customName: Schema.NullOr(Schema.String),
  includeInFleetStats: Schema.Boolean,
  sshName: Schema.optionalKey(Schema.NullOr(SshName)),
  customIcon: Schema.NullOr(MachineIcon),
  groupId: Schema.NullOr(MachineGroupId),
  purpose: Schema.NullOr(MachinePurpose),
  links: MachineLinks,
  features: MachineFeatures,
  allowsRepositories: Schema.optionalKey(Schema.Boolean),
  allowsT3Projects: Schema.optionalKey(Schema.Boolean),
  allowsSkills: Schema.optionalKey(Schema.Boolean),
  libraryFolders: Schema.optionalKey(Schema.Array(Schema.String)),
  connection: Connection,
  discoveryRoots: Schema.Array(DiscoveryRoot),
  archiveFolder: Schema.NullOr(Schema.String),
  resolvedArchiveFolder: Schema.optionalKey(Schema.String),
  archiveFolderStatus: Schema.NullOr(FolderStatus),
  lastDiscoveryAt: Schema.NullOr(Schema.DateTimeUtc),
  lastStatusAt: Schema.NullOr(Schema.DateTimeUtc),
  pairedAt: Schema.DateTimeUtc,
  usage: Schema.NullOr(SystemUsage),
  diskFigure: DiskFigure,
  trash: Schema.Array(RecordedTrashedCheckout),
  update: Schema.NullOr(AgentUpdate),
  waitingForRelease: Schema.optionalKey(Schema.Literal(true)),
  sessionCollection: Schema.Array(SessionCollection),
  t3CodeVersion: Schema.NullOr(Schema.String),
  codingAgents: Schema.NullOr(Schema.Array(CodingAgentProgram)),
  tailscale: Schema.NullOr(TailscaleDevice),
});
export type Machine = typeof Machine.Type;

export const MachineCheckout = Schema.Struct({
  machineId: MachineId,
  checkout: Checkout,
});
export type MachineCheckout = typeof MachineCheckout.Type;

export const Repository = Schema.Struct({
  key: RepositoryKey,
  identity: RepositoryIdentity,
  name: Schema.String,
  label: Schema.String,
  checkouts: Schema.Array(MachineCheckout),
  github: Schema.optionalKey(PullRequestReading),
});
export type Repository = typeof Repository.Type;

export const Fleet = Schema.Struct({
  hubVersion: Schema.String,
  hubCommit: Schema.NullOr(Schema.String),
  newerVersion: Schema.NullOr(Schema.String),
  machines: Schema.Array(Machine),
  groups: Schema.Array(MachineGroup),
  repositories: Schema.Array(Repository),
  archive: Schema.Array(Repository),
  sharedArchiveCount: Schema.optionalKey(Schema.Int),
  polling: PollingSettings,
  cleanup: CleanupSettings,
  automation: AutomationSettings,
  prices: SetPrices,
});
export type Fleet = typeof Fleet.Type;

export function machineLabel(machine: Pick<Machine, "customName" | "info">): string {
  return machine.customName ?? machine.info.prettyName ?? machine.info.hostname;
}
