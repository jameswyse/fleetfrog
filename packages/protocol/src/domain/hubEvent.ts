import { Schema, Struct } from "effect";

import { AutomationPatch } from "./automation.ts";
import { BackupField } from "./backup.ts";
import { CleanupChange, CleanupSettings } from "./cleanup.ts";
import { ContainerAction } from "./containerControl.ts";
import { GithubOwner, IgnoredGithubOwnerChange } from "./github.ts";
import { HistoryTool } from "./history.ts";
import { MachineId } from "./machine.ts";
import { MachineFeature, MachinePurpose } from "./machineFeature.ts";
import { PriceChange } from "./modelPrices.ts";
import { PackageTool } from "./packageCaches.ts";
import { PollingPatch } from "./polling.ts";
import { RunnerPriceChange } from "./runnerPrices.ts";
import { SshName } from "./sshName.ts";
import { Role, UserId } from "./user.ts";

export const ActivityKind = Schema.Literals([
  "Git",
  "Machines",
  "Projects",
  "Library",
  "Clients",
  "Sessions",
  "Skills",
  "Accounts",
  "Settings",
]);
export type ActivityKind = typeof ActivityKind.Type;

export const AccountField = Schema.Literals([
  "Name",
  "Email",
  "Role",
  "Password",
  "Provider",
  "Tailscale",
  "StorageAllowance",
]);
export type AccountField = typeof AccountField.Type;

export const OidcField = Schema.Literals([
  "providerName",
  "issuerUrl",
  "clientId",
  "clientSecret",
  "dashboardUrl",
  "adminGroup",
  "requiredGroup",
]);
export type OidcField = typeof OidcField.Type;

const account = { userId: UserId, name: Schema.String };

const accountRole = {
  role: Role,
  roleFrom: Schema.optionalKey(Schema.Literal("ProviderGroup")),
};

const credentialReplaced = { replaced: Schema.optionalKey(Schema.Literal(true)) };

export const ApprovalAction = Schema.Literals([
  "Discard",
  "DeleteLibraryComment",
  "DeleteLibraryItem",
  "DeleteProject",
  "DeleteRecord",
  "DeleteSession",
  "DeleteLibraryVersion",
  "DeleteArchive",
  "DeleteCopy",
  "Trash",
  "ClearRebuildable",
  "RemoveWorktree",
  "UpdateService",
  "CleanPackageCache",
  "CleanContainers",
  "EmptyTrash",
  "EmptyTrashAutomatically",
  "ChangeSettings",
  "RemoveMachine",
  "SyncToT3Code",
  "PublishSkills",
]);
export type ApprovalAction = typeof ApprovalAction.Type;

export const HubEvent = Schema.TaggedUnion({
  RescanRequested: { machineId: MachineId, machineName: Schema.String },
  CancellationRequested: { batchId: Schema.String, runId: Schema.optionalKey(Schema.String) },
  MachinePaired: { machineId: MachineId, machineName: Schema.String },
  ContainerLogsOpened: {
    machineId: MachineId,
    machineName: Schema.String,
    container: Schema.String,
  },
  ServiceUpdateRequested: {
    machineId: MachineId,
    machineName: Schema.String,
    target: Schema.String,
    restore: Schema.Boolean,
  },
  PackageCacheCleanupRequested: {
    machineId: MachineId,
    machineName: Schema.String,
    tool: PackageTool,
  },
  PackageCacheCleanupFinished: {
    machineId: MachineId,
    machineName: Schema.String,
    tool: PackageTool,
    outcome: Schema.Literals(["Cleaned", "Skipped", "Failed", "Unknown"]),
  },
  ContainerCleanupRequested: {
    machineId: MachineId,
    machineName: Schema.String,
    targets: Schema.Array(Schema.String),
  },
  ContainerControlRequested: {
    machineId: MachineId,
    machineName: Schema.String,
    action: ContainerAction,
    target: Schema.String,
  },
  MachineRemoved: { machineId: MachineId, machineName: Schema.String },
  MachineRenamed: { machineId: MachineId, from: Schema.String, to: Schema.String },
  DiscoveryRootsChanged: {
    machineId: MachineId,
    machineName: Schema.String,
    roots: Schema.Array(Schema.String),
  },
  PollingChanged: { patch: PollingPatch },
  IntegrationsChanged: {},
  AlertDismissalChanged: { title: Schema.String, dismissed: Schema.Boolean },
  AlertSwitched: {
    condition: Schema.String,
    title: Schema.NullOr(Schema.String),
    place: Schema.NullOr(Schema.String),
    on: Schema.Boolean,
  },
  CleanupChanged: {
    change: Schema.Union([CleanupChange, Schema.TaggedStruct("Replaced", CleanupSettings.fields)]),
  },
  TracingChanged: { enabled: Schema.Boolean },
  AutomationChanged: { patch: AutomationPatch },
  PriceChanged: PriceChange.fields,
  RunnerPriceChanged: RunnerPriceChange.fields,
  ArchiveFolderChanged: {
    machineId: MachineId,
    machineName: Schema.String,
    folder: Schema.NullOr(Schema.String),
  },
  FileTransfer: {
    state: Schema.Literals(["Started", "Sent", "Failed", "Cancelled"]),
    machineId: MachineId,
    destinationId: MachineId,
    files: Schema.Int,
    replacements: Schema.Int,
    from: Schema.String,
    to: Schema.String,
    source: Schema.String,
    destination: Schema.String,
    names: Schema.Array(Schema.String),
    bytes: Schema.Int,
  },
  RepositoryFolderCreated: {
    machineId: MachineId,
    machineName: Schema.String,
    path: Schema.String,
  },
  AgentPermissionUnconfirmed: {
    machineId: MachineId,
    machineName: Schema.String,
    request: Schema.String,
  },
  AgentPermissionChanged: {
    machineId: MachineId,
    machineName: Schema.String,
    change: Schema.String,
  },
  AgentUpdateStarted: {
    machineId: MachineId,
    machineName: Schema.String,
    version: Schema.String,
  },
  MachineFeatureChanged: {
    machineId: MachineId,
    machineName: Schema.String,
    feature: MachineFeature,
    enabled: Schema.Boolean,
  },
  MachinePurposeChanged: {
    machineId: MachineId,
    machineName: Schema.String,
    purpose: Schema.NullOr(MachinePurpose),
  },
  MachineSshNameChanged: {
    machineId: MachineId,
    machineName: Schema.String,
    sshName: Schema.NullOr(SshName),
  },
  MachineFleetStatsChanged: {
    machineId: MachineId,
    machineName: Schema.String,
    includeInFleetStats: Schema.Boolean,
  },
  MachineLinksChanged: {
    machineId: MachineId,
    machineName: Schema.String,
    links: Schema.Array(Schema.Struct({ name: Schema.String, address: Schema.String })),
  },
  SessionCollectionChanged: {
    machineId: MachineId,
    machineName: Schema.String,
    tool: HistoryTool,
    enabled: Schema.Boolean,
  },
  LibrarySettingsChanged: { maximumFileBytes: Schema.Int },
  BackupSettingsChanged: { fields: Schema.Array(BackupField) },
  BackupsTurnedOff: {},
  BackupFolderChanged: { enabled: Schema.Boolean },
  BackupScheduleChanged: {},
  FolderBackupFinished: { bytes: Schema.Finite },
  FolderBackupFailed: { reason: Schema.String },
  BackupEncryptionChanged: { encrypted: Schema.Boolean },
  BackupKeyShown: {},
  BackupFinished: { bytes: Schema.Finite },
  BackupFailed: { reason: Schema.String },
  GithubConnected: {
    login: Schema.String,
    owner: Schema.optionalKey(GithubOwner),
    ...credentialReplaced,
  },
  GithubDisconnected: { owner: Schema.optionalKey(GithubOwner) },
  IgnoredGithubOwnersChanged: IgnoredGithubOwnerChange.fields,
  BoatConnected: credentialReplaced,
  BoatDisconnected: {},
  ExeDevConnected: credentialReplaced,
  ExeDevDisconnected: {},
  FlyConnected: credentialReplaced,
  FlyDisconnected: {},
  TailscaleConnected: credentialReplaced,
  TailscaleDisconnected: {},
  AccountCreated: { ...account, ...accountRole },
  AccountChanged: { ...account, fields: Schema.Array(AccountField), ...accountRole },
  AccountDeleted: account,
  SignInMethodChanged: {
    method: Schema.Literals(["passwords", "provider", "tailscale"]),
    enabled: Schema.Boolean,
  },
  SignInTurnedOff: {},
  OidcSettingsChanged: { fields: Schema.Array(OidcField) },
  ProjectCreated: {},
  ProjectRenamed: {},
  ProjectChanged: {},
  ProjectDeleted: {},
  ProjectMirrored: {
    machineId: MachineId,
    machineName: Schema.String,
    confirmed: Schema.Boolean,
  },
  LibraryVersionSaved: {},
  LibraryItemChanged: {},
  LibraryArchived: {},
  LibraryUnarchived: {},
  LibraryTrashed: {},
  LibraryRestored: {},
  LibraryErased: {},
  LibraryExpired: {},
  ClientConnected: { through: Schema.Literals(["SignIn", "Token"]) },
  ClientChanged: {},
  ClientSettingChanged: {
    setting: Schema.Literals([
      "icon",
      "disk",
      "groups",
      "repos",
      "tailscale",
      "preferences",
      "gravatar",
      "providerIcon",
      "menuBar",
    ]),
  },
  ClientRevoked: {
    reason: Schema.Literals(["Owner", "SignedOut", "CodeReused", "RefreshTokenReused"]),
  },
  ActionRequested: { action: ApprovalAction },
  ActionApproved: { action: ApprovalAction },
  ActionDeclined: { action: ApprovalAction },
  SkillsPublished: {},
  SessionMoved: {},
  SessionDeleted: {},
});
export type HubEvent = typeof HubEvent.Type;
type HubEventTag = HubEvent["_tag"];

export const ProjectChange = Schema.Literals([
  "RepositoryLinked",
  "RepositoryChanged",
  "RepositoryUnlinked",
  "ReferenceAdded",
  "ReferenceChanged",
  "ReferenceRemoved",
  "ServicesOrdered",
  "RecordAdded",
  "RecordConfirmed",
  "RecordDeleted",
  "ProblemReported",
  "ProblemEdited",
  "ProblemUpdatePosted",
  "ProblemUpdateEdited",
  "ProblemUpdateDeleted",
  "ProblemsMerged",
  "ProblemSeparated",
  "ProblemFixed",
  "ProblemDismissed",
  "ProblemReopened",
  "ProblemDeleted",
]);
export type ProjectChange = typeof ProjectChange.Type;

export const OwnerDetail = Schema.Struct({
  name: Schema.optionalKey(Schema.String),
  previousName: Schema.optionalKey(Schema.String),
  change: Schema.optionalKey(ProjectChange),
  version: Schema.optionalKey(Schema.Int),
  others: Schema.optionalKey(Schema.Int),
  projectsChanged: Schema.optionalKey(Schema.Literal(true)),
  folder: Schema.optionalKey(Schema.NullOr(Schema.String)),
  pinned: Schema.optionalKey(Schema.Boolean),
  iconChanged: Schema.optionalKey(Schema.Literal(true)),
  sessionAccess: Schema.optionalKey(Schema.Boolean),
  settingsAccess: Schema.optionalKey(Schema.Boolean),
  containersAccess: Schema.optionalKey(Schema.Boolean),
  containerControlAccess: Schema.optionalKey(Schema.Boolean),
  containerCleanupAccess: Schema.optionalKey(Schema.Boolean),
  skillsAccess: Schema.optionalKey(Schema.Boolean),
  restoredFrom: Schema.optionalKey(Schema.Int),
  fleetAccess: Schema.optionalKey(Schema.Boolean),
  mirrored: Schema.optionalKey(
    Schema.Struct({
      added: Schema.Boolean,
      restored: Schema.Boolean,
      previousIcon: Schema.optionalKey(Schema.NullOr(Schema.String)),
      folders: Schema.Array(Schema.String),
      archived: Schema.Array(Schema.String),
    }),
  ),
  viaClient: Schema.optionalKey(Schema.String),
  askedBy: Schema.optionalKey(Schema.String),
});
export type OwnerDetail = typeof OwnerDetail.Type;

const eventRules = {
  RescanRequested: { kind: "Machines", audience: "Everyone" },
  CancellationRequested: { kind: "Machines", audience: "Owner" },
  MachinePaired: { kind: "Machines", audience: "Everyone" },
  ContainerLogsOpened: { kind: "Machines", audience: "Admins" },
  ServiceUpdateRequested: { kind: "Machines", audience: "Admins" },
  PackageCacheCleanupRequested: { kind: "Machines", audience: "Admins" },
  PackageCacheCleanupFinished: { kind: "Machines", audience: "Admins" },
  ContainerCleanupRequested: { kind: "Machines", audience: "Admins" },
  ContainerControlRequested: { kind: "Machines", audience: "Admins" },
  MachineRemoved: { kind: "Machines", audience: "Everyone" },
  MachineRenamed: { kind: "Machines", audience: "Everyone" },
  DiscoveryRootsChanged: { kind: "Machines", audience: "Everyone" },
  ArchiveFolderChanged: { kind: "Machines", audience: "Everyone" },
  MachineFeatureChanged: { kind: "Machines", audience: "Everyone" },
  MachinePurposeChanged: { kind: "Machines", audience: "Everyone" },
  MachineLinksChanged: { kind: "Machines", audience: "Everyone" },
  MachineSshNameChanged: { kind: "Machines", audience: "Everyone" },
  MachineFleetStatsChanged: { kind: "Machines", audience: "Everyone" },
  FileTransfer: { kind: "Machines", audience: "Admins" },
  RepositoryFolderCreated: { kind: "Machines", audience: "Everyone" },
  PollingChanged: { kind: "Settings", audience: "Everyone" },
  IntegrationsChanged: { kind: "Settings", audience: "Everyone" },
  CleanupChanged: { kind: "Settings", audience: "Everyone" },
  TracingChanged: { kind: "Settings", audience: "Everyone" },
  AutomationChanged: { kind: "Settings", audience: "Everyone" },
  RunnerPriceChanged: { kind: "Settings", audience: "Admins" },
  PriceChanged: { kind: "Settings", audience: "Admins" },
  AlertDismissalChanged: { kind: "Settings", audience: "Admins" },
  AlertSwitched: { kind: "Settings", audience: "Admins" },
  AgentPermissionUnconfirmed: { kind: "Machines", audience: "Admins" },
  AgentPermissionChanged: { kind: "Machines", audience: "Admins" },
  AgentUpdateStarted: { kind: "Machines", audience: "Admins" },
  SessionCollectionChanged: { kind: "Sessions", audience: "Admins" },
  LibrarySettingsChanged: { kind: "Settings", audience: "Admins" },
  BackupSettingsChanged: { kind: "Settings", audience: "Admins" },
  BackupFolderChanged: { kind: "Settings", audience: "Admins" },
  BackupScheduleChanged: { kind: "Settings", audience: "Admins" },
  FolderBackupFinished: { kind: "Settings", audience: "Admins" },
  FolderBackupFailed: { kind: "Settings", audience: "Admins" },
  BackupsTurnedOff: { kind: "Settings", audience: "Admins" },
  BackupEncryptionChanged: { kind: "Settings", audience: "Admins" },
  BackupKeyShown: { kind: "Settings", audience: "Admins" },
  BackupFinished: { kind: "Settings", audience: "Admins" },
  BackupFailed: { kind: "Settings", audience: "Admins" },
  GithubConnected: { kind: "Settings", audience: "Admins" },
  GithubDisconnected: { kind: "Settings", audience: "Admins" },
  IgnoredGithubOwnersChanged: { kind: "Settings", audience: "Admins" },
  BoatConnected: { kind: "Settings", audience: "Admins" },
  BoatDisconnected: { kind: "Settings", audience: "Admins" },
  ExeDevConnected: { kind: "Settings", audience: "Admins" },
  ExeDevDisconnected: { kind: "Settings", audience: "Admins" },
  FlyConnected: { kind: "Settings", audience: "Admins" },
  FlyDisconnected: { kind: "Settings", audience: "Admins" },
  TailscaleConnected: { kind: "Settings", audience: "Admins" },
  TailscaleDisconnected: { kind: "Settings", audience: "Admins" },
  AccountCreated: { kind: "Accounts", audience: "Admins" },
  AccountChanged: { kind: "Accounts", audience: "Admins" },
  AccountDeleted: { kind: "Accounts", audience: "Admins" },
  SignInMethodChanged: { kind: "Accounts", audience: "Admins" },
  SignInTurnedOff: { kind: "Accounts", audience: "Admins" },
  OidcSettingsChanged: { kind: "Accounts", audience: "Admins" },
  ProjectCreated: { kind: "Projects", audience: "Owner" },
  ProjectRenamed: { kind: "Projects", audience: "Owner" },
  ProjectChanged: { kind: "Projects", audience: "Owner" },
  ProjectDeleted: { kind: "Projects", audience: "Owner" },
  ProjectMirrored: { kind: "Projects", audience: "Owner" },
  LibraryVersionSaved: { kind: "Library", audience: "Owner" },
  LibraryItemChanged: { kind: "Library", audience: "Owner" },
  LibraryArchived: { kind: "Library", audience: "Owner" },
  LibraryUnarchived: { kind: "Library", audience: "Owner" },
  LibraryTrashed: { kind: "Library", audience: "Owner" },
  LibraryRestored: { kind: "Library", audience: "Owner" },
  LibraryErased: { kind: "Library", audience: "Owner" },
  LibraryExpired: { kind: "Library", audience: "Owner" },
  ClientConnected: { kind: "Clients", audience: "Owner" },
  ClientSettingChanged: { kind: "Settings", audience: "Owner" },
  ClientChanged: { kind: "Clients", audience: "Owner" },
  ClientRevoked: { kind: "Clients", audience: "Owner" },
  ActionRequested: { kind: "Clients", audience: "Owner" },
  ActionApproved: { kind: "Clients", audience: "Owner" },
  ActionDeclined: { kind: "Clients", audience: "Owner" },
  SkillsPublished: { kind: "Skills", audience: "Owner" },
  SessionMoved: { kind: "Sessions", audience: "Owner" },
  SessionDeleted: { kind: "Sessions", audience: "Owner" },
} as const satisfies Record<
  HubEventTag,
  { kind: Exclude<ActivityKind, "Git">; audience: "Everyone" | "Admins" | "Owner" }
>;

type Rules = typeof eventRules;

export type OwnerEvent = Extract<
  HubEvent,
  {
    _tag: {
      [Tag in HubEventTag]: Rules[Tag]["audience"] extends "Owner" ? Tag : never;
    }[HubEventTag];
  }
>;
export type SharedEvent = Exclude<HubEvent, OwnerEvent>;

const eventTags = Struct.keys(eventRules);

export const eventsForEveryone = eventTags.filter((tag) => eventRules[tag].audience === "Everyone");

export function eventsOfKinds(kinds: ReadonlyArray<ActivityKind>): ReadonlyArray<HubEventTag> {
  return eventTags.filter((tag) => kinds.includes(eventRules[tag].kind));
}
