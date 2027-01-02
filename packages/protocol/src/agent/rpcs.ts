import { Context, Schema } from "effect";
import { Rpc, RpcGroup, RpcMiddleware } from "effect/rpc";

import { ActionRequest, ActionUpdate, AgentCapabilities } from "../domain/action.ts";
import { CleanupWorktree, GitGuard, RunId } from "../domain/activity.ts";
import { AgentOperation, AgentSettingsResult } from "../domain/agentSettings.ts";
import { ReportedCheckout } from "../domain/checkout.ts";
import { CodingAgentProgram } from "../domain/codingAgent.ts";
import { CleanupItem } from "../domain/containerCleanup.ts";
import { ContainerChange, ContainerOutcome } from "../domain/containerControl.ts";
import { AgentLogPage, LogWindow } from "../domain/containerLogs.ts";
import { ContainerReading } from "../domain/containers.ts";
import { Count } from "../domain/count.ts";
import { CleanupTarget, DiskUseResult } from "../domain/diskUse.ts";
import { TransferCommand, TransferReply } from "../domain/fileTransfer.ts";
import { FolderOutcome, FolderStatus } from "../domain/fleet.ts";
import { HistoryTool, CollectionCounts } from "../domain/history.ts";
import { LibraryFolderReply, LibraryFolderRequest } from "../domain/libraryFolder.ts";
import { HomeLimits, LimitsTurn, LimitTool } from "../domain/limits.ts";
import { LiveUsage, ReportedMachineInfo } from "../domain/machine.ts";
import { CacheStamp, PackageCacheResult, PackageTool } from "../domain/packageCaches.ts";
import { ReportedList, ReportedText } from "../domain/reported.ts";
import { RequestTrace } from "../domain/requestTrace.ts";
import { ServiceCommand } from "../domain/serviceUpdate.ts";
import { SharedRecord, SharedInspection } from "../domain/sharedArchive.ts";
import { StorageUnavailable } from "../domain/storageUnavailable.ts";
import { T3CodeTurn, T3ThreadAnswer } from "../domain/t3Code.ts";
import { T3ProjectsReply, T3ProjectsRequest } from "../domain/t3Projects.ts";
import { BorrowingClones, InspectionResult, TrashedCheckout } from "../domain/trash.ts";
import { InstalledSkills, SkillList, WantedSkills } from "../skills/installedSkills.ts";
import { SkillFile } from "../skills/skillSet.ts";
import {
  AwaitedSessions,
  HistoryActivityReply,
  HistoryPositions,
  HistoryReply,
  MissingSessions,
  SessionTitles,
} from "./history.ts";
import { MenuBarReading } from "./menuBar.ts";
import { ReportedUsage } from "./reportedUsage.ts";

import type { MachineId } from "../domain/machine.ts";

export type { GitGuard };

export class CurrentMachine extends Context.Service<CurrentMachine, { readonly id: MachineId }>()(
  "fleetfrog/CurrentMachine",
) {}

export class Unauthorised extends Schema.TaggedError<
  Unauthorised,
  { readonly brand: unique symbol }
>()("Unauthorised", {}) {}

export class AgentReleasePending extends Schema.TaggedError<
  AgentReleasePending,
  { readonly brand: unique symbol }
>()("AgentReleasePending", { message: Schema.String }) {}

export class AgentAuthentication extends RpcMiddleware.Service<
  AgentAuthentication,
  { provides: CurrentMachine }
>()("fleetfrog/AgentAuthentication", { error: Schema.Union([Unauthorised, StorageUnavailable]) }) {}

const AgentSchedule = Schema.Struct({
  statusSeconds: Schema.Int,
  discoverySeconds: Schema.Int,
  githubSeconds: Schema.Int,
  liveUsageSeconds: Schema.optionalKey(Schema.Int),
  dashboardVisible: Schema.optionalKey(Schema.Boolean),
});

export const HubCommand = Schema.TaggedUnion({
  Configure: {
    discoveryRoots: Schema.Array(Schema.String),
    schedule: AgentSchedule,
    archiveFolder: Schema.NullOr(Schema.String),
    collectSessions: Schema.Array(HistoryTool),
    limitTools: Schema.Array(LimitTool),
    decompressedMessageLimit: Schema.optionalKey(Count),
    readsT3Threads: Schema.optionalKey(Schema.Boolean),
    savesSessionTitles: Schema.optionalKey(Schema.Boolean),
    missingSessionSeconds: Schema.optionalKey(Count),
    watchingContainers: Schema.optionalKey(Schema.Boolean),
    recordsCodingAgents: Schema.optionalKey(Schema.Boolean),
    postQuantumFingerprint: Schema.optionalKey(Schema.String),
    skills: Schema.optionalKey(WantedSkills),
  },
  Refresh: {},
  RefreshLimits: {},
  RunAction: { runId: RunId, request: ActionRequest, guard: Schema.optionalKey(GitGuard) },
  RunCleanup: {
    runId: RunId,
    request: Schema.Union([
      CleanupWorktree,
      ActionRequest.cases.ClearRebuildable,
      Schema.Struct({
        ...ActionRequest.cases.Delete.fields,
        discardUniqueWork: Schema.Literal(false),
      }),
      ActionRequest.cases.Archive,
      ActionRequest.cases.Trash,
    ]),
    target: CleanupTarget,
  },
  CancelAction: { runId: RunId },
  ReadContainerLogs: { requestId: Schema.String, window: LogWindow },
  CancelContainerLogs: { requestId: Schema.String },
  UpdateService: { requestId: Schema.String, request: ServiceCommand },
  MeasurePackageCaches: { requestId: Schema.String },
  StopMeasuringPackageCaches: { requestId: Schema.String },
  CleanPackageCache: { requestId: Schema.String, tool: PackageTool, stamp: CacheStamp },
  CleanContainers: { requestId: Schema.String, items: Schema.NonEmptyArray(CleanupItem) },
  CheckContainerUpdates: {},
  ControlContainers: { requestId: Schema.String, change: ContainerChange },
  AgentSettings: {
    requestId: Schema.String,
    revision: Schema.String,
    actor: Schema.String,
    operation: AgentOperation,
  },
  Transfer: { requestId: Schema.String, request: TransferCommand },
  ReadLibraryFolder: { requestId: Schema.String, request: LibraryFolderRequest },
  CreateFolder: { requestId: Schema.String, path: Schema.String },
  T3Projects: { requestId: Schema.String, request: T3ProjectsRequest },
  Inspect: {
    sharedArchive: Schema.optionalKey(Schema.Boolean),
    borrowingClones: Schema.optionalKey(Schema.Boolean),
    localOnly: Schema.optionalKey(Schema.Boolean),
    requestId: Schema.String,
    path: Schema.String,
    worktree: Schema.NullOr(Schema.String),
  },
  MeasureDiskUse: {
    requestId: Schema.String,
    repositoriesOnly: Schema.optionalKey(Schema.Boolean),
  },
  StopMeasuringDiskUse: {},
  Update: { version: Schema.String },
  SetMenuBar: { visible: Schema.Boolean },
});
export type HubCommand = typeof HubCommand.Type;

export const ReportedRoot = Schema.Struct({
  path: ReportedText,
  status: FolderStatus,
  resolvedPath: Schema.optionalKey(ReportedText),
});
export type ReportedRoot = typeof ReportedRoot.Type;

export const ScanReport = Schema.TaggedUnion({
  Discovery: {
    checkouts: ReportedList(ReportedCheckout),
    roots: ReportedList(
      Schema.Struct({
        ...ReportedRoot.fields,
        status: Schema.Literals(["Folder", "Missing", "NotFolder"]),
      }),
    ),
    completedAt: Schema.DateTimeUtc,
  },
  Trash: { items: ReportedList(TrashedCheckout) },
  Status: {
    changed: ReportedList(ReportedCheckout),
    removedPaths: ReportedList(ReportedText),
    unavailablePaths: Schema.optionalKey(ReportedList(ReportedText)),
    discoveredRoots: Schema.optionalKey(ReportedList(ReportedRoot)),
    completedAt: Schema.DateTimeUtc,
  },
});
export type ScanReport = typeof ScanReport.Type;

export class AgentRpcs extends RpcGroup.make(
  Rpc.make("Connect", {
    payload: { info: ReportedMachineInfo, capabilities: AgentCapabilities },
    success: HubCommand,
    stream: true,
  }),
  Rpc.make("Report", { payload: { report: ScanReport } }),
  Rpc.make("Advertise", { payload: { capabilities: AgentCapabilities } }),
  Rpc.make("BeginArchiveDeletion", { payload: { runId: RunId }, success: Schema.Boolean }),
  Rpc.make("RegisterArchive", {
    payload: { runId: RunId, record: SharedRecord },
    success: Schema.Boolean,
  }),
  Rpc.make("ReportAction", { payload: { runId: RunId, update: ActionUpdate } }),
  Rpc.make("ReportAgentSettings", {
    payload: { requestId: Schema.String, ...AgentSettingsResult.fields },
  }),
  Rpc.make("ReportTransfer", { payload: { requestId: Schema.String, reply: TransferReply } }),
  Rpc.make("ReportLibraryFolder", {
    payload: { requestId: Schema.String, reply: LibraryFolderReply },
  }),
  Rpc.make("ReportFolder", { payload: { requestId: Schema.String, outcome: FolderOutcome } }),
  Rpc.make("ReportT3Projects", {
    payload: { requestId: Schema.String, reply: T3ProjectsReply },
  }),
  Rpc.make("ReportUsage", {
    payload: {
      usage: ReportedUsage,
      tailscaleNode: Schema.optionalKey(ReportedText),
      readyToMeasureDisk: Schema.optionalKey(Schema.Boolean),
    },
  }),
  Rpc.make("ReportContainerLogs", { payload: { requestId: Schema.String, page: AgentLogPage } }),
  Rpc.make("ReportContainerControl", {
    payload: { requestId: Schema.String, result: ContainerOutcome },
  }),
  Rpc.make("ReportContainers", { payload: { reading: ContainerReading } }),
  Rpc.make("ReportLiveUsage", { payload: { usage: LiveUsage } }),
  Rpc.make("ReportInspection", {
    payload: {
      requestId: Schema.String,
      result: Schema.Union([InspectionResult, SharedInspection, BorrowingClones]),
    },
  }),
  Rpc.make("ReportPackageCaches", {
    payload: { requestId: Schema.String, result: PackageCacheResult },
  }),
  Rpc.make("ReportDiskUse", {
    payload: { requestId: Schema.String, result: DiskUseResult },
  }),
  Rpc.make("ReportSessions", { payload: { counts: Schema.Array(CollectionCounts) } }),
  Rpc.make("ReportSessionTitles", { payload: SessionTitles }),
  Rpc.make("ReportMissingSessions", { payload: MissingSessions, success: AwaitedSessions }),
  Rpc.make("ReportLimits", {
    payload: { homes: Schema.Array(HomeLimits) },
    success: LimitsTurn,
  }),
  Rpc.make("ReadMenuBar", {
    payload: { refresh: Schema.Boolean },
    success: MenuBarReading,
  }),
  Rpc.make("ReportT3Code", {
    payload: {
      version: Schema.NullOr(ReportedText),
      answer: Schema.optionalKey(T3ThreadAnswer),
    },
    success: T3CodeTurn,
  }),
  Rpc.make("ReportCodingAgents", { payload: { programs: Schema.Array(CodingAgentProgram) } }),
  Rpc.make("ReadSkillList", { payload: {}, success: Schema.NullOr(SkillList) }),
  Rpc.make("ReadSkillContents", {
    payload: { checksum: SkillFile.fields.checksum, offset: SkillFile.fields.size },
    success: Schema.NullOr(Schema.Uint8ArrayFromBase64),
  }),
  Rpc.make("ReportSkills", { payload: { report: InstalledSkills } }),
  Rpc.make("HistoryPositions", { payload: Schema.Unknown, success: HistoryPositions })
    .annotate(RequestTrace, "history")
    .annotate(Rpc.TracingEnabled, "client"),
  Rpc.make("HistoryBatch", { payload: Schema.Unknown, success: HistoryReply })
    .annotate(RequestTrace, "history")
    .annotate(Rpc.TracingEnabled, "client"),
  Rpc.make("HistoryActivity", { payload: Schema.Unknown, success: HistoryActivityReply })
    .annotate(RequestTrace, "history")
    .annotate(Rpc.TracingEnabled, "client"),
  Rpc.make("Heartbeat"),
  Rpc.make("TargetVersion", {
    success: Schema.Struct({ version: Schema.String }),
    error: AgentReleasePending,
  }),
  Rpc.make("ReportUpdateFailure", {
    payload: {
      version: ReportedText,
      message: ReportedText,
      rolledBack: Schema.optionalKey(Schema.Boolean),
    },
  }),
).middleware(AgentAuthentication) {}

export const heartbeatSeconds = 15;
export const heartbeatTimeoutSeconds = 3 * heartbeatSeconds;
