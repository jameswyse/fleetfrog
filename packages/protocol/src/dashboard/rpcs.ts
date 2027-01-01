import { Context, Schema } from "effect";
import { Rpc, RpcGroup, RpcMiddleware } from "effect/rpc";

import {
  ActivityFilter,
  ActivityLimit,
  ActivityPage,
  BatchDetail,
  BatchId,
  BatchRequest,
  RunId,
  RunsSnapshot,
} from "../domain/activity.ts";
import { AgentOperation, AgentSettingsResult } from "../domain/agentSettings.ts";
import {
  ActiveAlert,
  AlertDismissal,
  AlertSwitch,
  AlertTurnedOff,
  PastAlerts,
  PastAlertsQuery,
} from "../domain/alert.ts";
import { AutomationPatch } from "../domain/automation.ts";
import { BackupInput, BackupStatus, BackupPolicy, BackupVolume } from "../domain/backup.ts";
import { CleanupChange } from "../domain/cleanup.ts";
import { CleanupSelection } from "../domain/containerCleanup.ts";
import { ContainerControl, ContainerOutcome, ContainerMember } from "../domain/containerControl.ts";
import { LogOverlap, LogPage, LogQuery } from "../domain/containerLogs.ts";
import { ContainerSnapshot } from "../domain/containers.ts";
import { Count } from "../domain/count.ts";
import { DiskFigure } from "../domain/disk.ts";
import { CopyScan, DiskUseState } from "../domain/diskUse.ts";
import { CollectionChange, DiscoveryRootChange, FolderOutcome } from "../domain/fleet.ts";
import { FleetChange } from "../domain/fleetChange.ts";
import {
  GithubOwner,
  IgnoredGithubOwnerChange,
  GithubStatus,
  GithubToken,
} from "../domain/github.ts";
import { LiveReadings } from "../domain/liveReadings.ts";
import { MachineId } from "../domain/machine.ts";
import { MachineFeature, MachinePurpose } from "../domain/machineFeature.ts";
import { MachineGroup, MachineGroupId } from "../domain/machineGroup.ts";
import { MachineIconChoice } from "../domain/machineIcon.ts";
import { MachineLinks } from "../domain/machineLink.ts";
import { DiskReadings, MachineReadings, ReadingRange } from "../domain/machineReading.ts";
import { PriceChange } from "../domain/modelPrices.ts";
import { CacheChoice, CacheCleanupResult, PackageCacheResult } from "../domain/packageCaches.ts";
import { PollingPatch } from "../domain/polling.ts";
import { PreferencesPatch, Preferences } from "../domain/preferences.ts";
import { RepositoryKey } from "../domain/repositoryIdentity.ts";
import { RepositoryLayout, SavedRepositoryLayout } from "../domain/repositoryLayout.ts";
import { RequestTrace } from "../domain/requestTrace.ts";
import { RunnerPrices, RunnerPriceChange } from "../domain/runnerPrices.ts";
import { CloudSandboxesStatus, NewSandboxConnection, SandboxProvider } from "../domain/sandbox.ts";
import { ServiceUpdate } from "../domain/serviceUpdate.ts";
import { SharedArchivePage } from "../domain/sharedArchive.ts";
import { SshName } from "../domain/sshName.ts";
import { StorageUnavailable } from "../domain/storageUnavailable.ts";
import {
  IgnoredTailscaleDeviceChange,
  TailscaleClientSecret,
  TailscaleStatus,
} from "../domain/tailscale.ts";
import { TraceSettings, TraceStatus } from "../domain/tracing.ts";
import { CappedNames, InspectionResult } from "../domain/trash.ts";
import { UploadedImage } from "../domain/uploadedImage.ts";
import {
  AuthSettingsView,
  DisplayName,
  OidcInput,
  Email,
  Password,
  PasswordAttempt,
  Role,
  StorageAllowance,
  User,
  UserId,
} from "../domain/user.ts";
import { LibrarySettings, LibraryStorageUsage, LibraryUsage } from "../library/libraryItem.ts";
import { MachineApproval, PairingRequest } from "../pairing/browserPairing.ts";
import { PairingDetails, NewMachineSettings } from "./adminSettings.ts";
import { ApprovalRpcs } from "./approvals.ts";
import { ChangeTopic } from "./changeTopic.ts";
import { ClientAuthentication, ProjectsUnavailable, WatchProjects } from "./clientRpcs.ts";
import { GridSession, LocalWorkPage, LocalWorkQuery } from "./localWork.ts";
import { PullRequestQuery, PullRequestPage } from "./pullRequests.ts";
import { T3ProjectRpcs } from "./t3ProjectUpdate.ts";

export const Access = Context.Reference<Role | "signedInAdmin">("fleetfrog/Access", {
  defaultValue: () => "admin",
});

export type Viewer =
  | { readonly _tag: "Anyone" }
  | {
      readonly _tag: "SignedIn";
      readonly userId: UserId;
      readonly role: Role;
      readonly sessionHash: string;
    };

export function viewerRole(viewer: Viewer): Role {
  return viewer._tag === "Anyone" ? "admin" : viewer.role;
}

export function isSignedInAdmin(
  viewer: Viewer,
): viewer is Extract<Viewer, { readonly _tag: "SignedIn" }> {
  return viewer._tag === "SignedIn" && viewer.role === "admin";
}

export class CurrentViewer extends Context.Service<CurrentViewer, Viewer>()(
  "fleetfrog/CurrentViewer",
) {}

export class NotSignedIn extends Schema.TaggedError<
  NotSignedIn,
  { readonly brand: unique symbol }
>()("NotSignedIn", {}) {}

export class RepositoryLayoutChanged extends Schema.TaggedError<
  RepositoryLayoutChanged,
  { readonly brand: unique symbol }
>()("RepositoryLayoutChanged", { current: SavedRepositoryLayout }) {}

export class Forbidden extends Schema.TaggedError<Forbidden, { readonly brand: unique symbol }>()(
  "Forbidden",
  {},
) {}

export class DashboardAuthentication extends RpcMiddleware.Service<
  DashboardAuthentication,
  { provides: CurrentViewer }
>()("fleetfrog/DashboardAuthentication", {
  error: Schema.Union([NotSignedIn, Forbidden, StorageUnavailable]),
}) {}

export class UserNotFound extends Schema.TaggedError<
  UserNotFound,
  { readonly brand: unique symbol }
>()("UserNotFound", {
  userId: UserId,
}) {}

export class EmailTaken extends Schema.TaggedError<EmailTaken, { readonly brand: unique symbol }>()(
  "EmailTaken",
  {},
) {}

export class LastAdmin extends Schema.TaggedError<LastAdmin, { readonly brand: unique symbol }>()(
  "LastAdmin",
  {},
) {}

export class RoleManagedByGroup extends Schema.TaggedError<
  RoleManagedByGroup,
  { readonly brand: unique symbol }
>()("RoleManagedByGroup", {}) {}

export class CannotChangeOwnRole extends Schema.TaggedError<
  CannotChangeOwnRole,
  { readonly brand: unique symbol }
>()("CannotChangeOwnRole", {}) {}

export class OnlyWayToSignIn extends Schema.TaggedError<
  OnlyWayToSignIn,
  { readonly brand: unique symbol }
>()("OnlyWayToSignIn", {
  message: Schema.String,
}) {}

export class WrongPassword extends Schema.TaggedError<
  WrongPassword,
  { readonly brand: unique symbol }
>()("WrongPassword", {}) {}

export class TooManyAttempts extends Schema.TaggedError<
  TooManyAttempts,
  { readonly brand: unique symbol }
>()("TooManyAttempts", {
  retryAfterSeconds: Schema.Int,
}) {}

export class ManagedByProvider extends Schema.TaggedError<
  ManagedByProvider,
  { readonly brand: unique symbol }
>()("ManagedByProvider", {}) {}

export class ProviderRejected extends Schema.TaggedError<
  ProviderRejected,
  { readonly brand: unique symbol }
>()("ProviderRejected", {
  message: Schema.String,
}) {}

export class InvalidIcon extends Schema.TaggedError<
  InvalidIcon,
  { readonly brand: unique symbol }
>()("InvalidIcon", {}) {}

export class MachineGroupChanged extends Schema.TaggedError<
  MachineGroupChanged,
  { readonly brand: unique symbol }
>()("MachineGroupChanged", {}) {}

export class MachineGroupNameTaken extends Schema.TaggedError<
  MachineGroupNameTaken,
  { readonly brand: unique symbol }
>()("MachineGroupNameTaken", {}) {}

export class InvalidImage extends Schema.TaggedError<
  InvalidImage,
  { readonly brand: unique symbol }
>()("InvalidImage", {}) {}

export class TailscaleServeUnavailable extends Schema.TaggedError<
  TailscaleServeUnavailable,
  { readonly brand: unique symbol }
>()("TailscaleServeUnavailable", { message: Schema.String }) {}

export class MachineAlreadyApproved extends Schema.TaggedError<
  MachineAlreadyApproved,
  { readonly brand: unique symbol }
>()("MachineAlreadyApproved", {}) {}

export class SessionCollectionUnavailable extends Schema.TaggedError<
  SessionCollectionUnavailable,
  { readonly brand: unique symbol }
>()("SessionCollectionUnavailable", {}) {}

export class MenuBarUnavailable extends Schema.TaggedError<
  MenuBarUnavailable,
  { readonly brand: unique symbol }
>()("MenuBarUnavailable", {}) {}

export class MachineNotFound extends Schema.TaggedError<
  MachineNotFound,
  { readonly brand: unique symbol }
>()("MachineNotFound", {
  machineId: MachineId,
}) {}

export class FeatureUnsupported extends Schema.TaggedError<
  FeatureUnsupported,
  { readonly brand: unique symbol }
>()("FeatureUnsupported", { feature: MachineFeature }) {}

export class FeatureOffOnMachine extends Schema.TaggedError<
  FeatureOffOnMachine,
  { readonly brand: unique symbol }
>()("FeatureOffOnMachine", { feature: MachineFeature }) {}

export class RepositoryNotFound extends Schema.TaggedError<
  RepositoryNotFound,
  { readonly brand: unique symbol }
>()("RepositoryNotFound", { repositoryKey: RepositoryKey }) {}

export class NothingToRun extends Schema.TaggedError<
  NothingToRun,
  { readonly brand: unique symbol }
>()("NothingToRun", {}) {}

export class NoCloneSource extends Schema.TaggedError<
  NoCloneSource,
  { readonly brand: unique symbol }
>()("NoCloneSource", {}) {}

export class InvalidArchiveFolder extends Schema.TaggedError<
  InvalidArchiveFolder,
  { readonly brand: unique symbol }
>()("InvalidArchiveFolder", { reason: Schema.String }) {}

export class AgentNotUpdatable extends Schema.TaggedError<
  AgentNotUpdatable,
  { readonly brand: unique symbol }
>()("AgentNotUpdatable", {
  machineId: MachineId,
  busy: Schema.optionalKey(Schema.Boolean),
  pendingRelease: Schema.optionalKey(Schema.String),
}) {}

export class UpdateCheckFailed extends Schema.TaggedError<
  UpdateCheckFailed,
  { readonly brand: unique symbol }
>()("UpdateCheckFailed", {}) {}

export class BatchNotFound extends Schema.TaggedError<
  BatchNotFound,
  { readonly brand: unique symbol }
>()("BatchNotFound", {
  batchId: BatchId,
}) {}

export const CancelTarget = Schema.TaggedUnion({
  Batch: { batchId: BatchId },
  Run: { runId: RunId },
});
export type CancelTarget = typeof CancelTarget.Type;

export const activityPageSize = 50;
export { activityLimit } from "../domain/activity.ts";

export const RefreshTarget = Schema.TaggedUnion({
  All: {},
  Machine: { machineId: MachineId },
});
export type RefreshTarget = typeof RefreshTarget.Type;

export { AgentEndpoint, NewMachineSettings } from "./adminSettings.ts";

export const ApprovalTarget = Schema.Union([
  MachineId,
  NewMachineSettings,
  Schema.Struct({ platform: Schema.Literal("mac-app"), machineId: Schema.NullOr(MachineId) }),
]);

export const PairingOffer = Schema.Struct({
  code: Schema.String,
  endpoint: PairingDetails.fields.endpoint,
  certificateFingerprint: PairingDetails.fields.certificateFingerprint,
  postQuantumFingerprint: PairingDetails.fields.postQuantumFingerprint,
  expiresAt: PairingDetails.fields.expiresAt,
});
export type PairingOffer = typeof PairingOffer.Type;

export const machineInputs = {
  RenameMachine: Schema.Struct({
    machineId: MachineId,
    customName: Schema.NullOr(Schema.NonEmptyString),
  }),
  SetMachineIcon: Schema.Struct({ machineId: MachineId, icon: Schema.NullOr(MachineIconChoice) }),
  SetMachinePurpose: Schema.Struct({
    machineId: MachineId,
    purpose: Schema.NullOr(MachinePurpose),
  }),
  SetMachineLinks: Schema.Struct({ machineId: MachineId, links: MachineLinks }),
  SetMachineSshName: Schema.Struct({ machineId: MachineId, sshName: Schema.NullOr(SshName) }),
  SetMachineFleetStats: Schema.Struct({
    machineId: MachineId,
    includeInFleetStats: Schema.Boolean,
  }),
  SetMachineDiskFigure: Schema.Struct({ machineId: MachineId, figure: DiskFigure }),
  SetMachineGroup: Schema.Struct({ machineId: MachineId, groupId: Schema.NullOr(MachineGroupId) }),
  SaveMachineGroup: Schema.Struct({ group: MachineGroup, machines: Schema.Array(MachineId) }),
  ArrangeMachineGroups: Schema.Struct({ groupIds: Schema.Array(MachineGroupId) }),
  DeleteMachineGroup: Schema.Struct({ groupId: MachineGroupId }),
};

export const MachineGroups = Schema.Struct({
  groups: Schema.Array(MachineGroup),
  members: Schema.Record(MachineId, MachineGroupId),
  sandboxesBefore: Schema.optionalKey(Schema.NullOr(MachineGroupId)),
});

export const Installation = Schema.Struct({
  installedAt: Schema.DateTimeUtc,
  postgresVersion: Schema.String,
  databaseBytes: Count,
  people: Schema.NullOr(Count),
});
export type Installation = typeof Installation.Type;

export class TraceReceiverMissing extends Schema.TaggedError<
  TraceReceiverMissing,
  { readonly brand: unique symbol }
>()("TraceReceiverMissing", {}) {}

export const FleetRpcs = RpcGroup.make(
  Rpc.make("WatchFleet", { success: FleetChange, stream: true }).annotate(Access, "user"),
  Rpc.make("WatchGridSessions", { success: Schema.Array(GridSession), stream: true }).annotate(
    Access,
    "user",
  ),
  Rpc.make("WatchLocalWork", {
    payload: LocalWorkQuery.fields,
    success: LocalWorkPage,
    stream: true,
  }).annotate(Access, "user"),
  Rpc.make("WatchAlerts", { success: Schema.Array(ActiveAlert), stream: true }).annotate(
    Access,
    "user",
  ),
  Rpc.make("WatchPastAlerts", {
    payload: PastAlertsQuery.fields,
    success: PastAlerts,
    stream: true,
  }),
  Rpc.make("DismissAlert", { payload: AlertDismissal.fields }),
  Rpc.make("WatchAlertsTurnedOff", { success: Schema.Array(AlertTurnedOff), stream: true }),
  Rpc.make("SwitchAlert", { payload: AlertSwitch.fields }),
  Rpc.make("StayPresent", { success: Schema.Void, stream: true }).annotate(Access, "user"),
  Rpc.make("WatchChanges", { success: Schema.Array(ChangeTopic), stream: true }).annotate(
    Access,
    "user",
  ),
  Rpc.make("Refresh", { payload: { target: RefreshTarget }, error: MachineNotFound }).annotate(
    Access,
    "user",
  ),
  Rpc.make("RenameMachine", {
    payload: machineInputs.RenameMachine,
    error: MachineNotFound,
  })
    .annotate(RequestTrace, "rename")
    .annotate(Rpc.TracingEnabled, "client"),
  Rpc.make("SetMachineIcon", {
    payload: machineInputs.SetMachineIcon,
    error: Schema.Union([MachineNotFound, InvalidImage]),
  }),
  Rpc.make("SaveMachineGroups", {
    payload: { expected: MachineGroups, next: MachineGroups },
    error: Schema.Union([MachineGroupNameTaken, MachineGroupChanged]),
  }),
  Rpc.make("SaveMachineGroup", {
    payload: {
      ...machineInputs.SaveMachineGroup.fields,
      expected: Schema.optionalKey(MachineGroup),
      membershipChanges: Schema.optionalKey(Schema.Array(machineInputs.SetMachineGroup)),
    },
    error: Schema.Union([MachineGroupNameTaken, MachineGroupChanged]),
  }),
  Rpc.make("SetMachineGroup", {
    payload: machineInputs.SetMachineGroup,
    error: MachineNotFound,
  }),
  Rpc.make("SetMachinePurpose", {
    payload: machineInputs.SetMachinePurpose,
    error: MachineNotFound,
  }),
  Rpc.make("SetMachineSshName", {
    payload: machineInputs.SetMachineSshName,
    error: MachineNotFound,
  }),
  Rpc.make("SetMachineFleetStats", {
    payload: machineInputs.SetMachineFleetStats,
    error: MachineNotFound,
  }),
  Rpc.make("SetMachineLinks", {
    payload: machineInputs.SetMachineLinks,
    error: MachineNotFound,
  }),
  Rpc.make("SetMachineFeature", {
    payload: { machineId: MachineId, feature: MachineFeature, enabled: Schema.Boolean },
    error: Schema.Union([MachineNotFound, FeatureUnsupported, FeatureOffOnMachine]),
  }),
  Rpc.make("ManageAgent", {
    payload: { machineId: MachineId, revision: Schema.String, operation: AgentOperation },
    success: AgentSettingsResult,
  }),
  Rpc.make("SetMenuBar", {
    payload: { machineId: MachineId, visible: Schema.Boolean },
    error: MenuBarUnavailable,
  }),
  Rpc.make("SetMachineDiskFigure", {
    payload: machineInputs.SetMachineDiskFigure,
    error: MachineNotFound,
  }),
  Rpc.make("ArrangeMachineGroups", { payload: machineInputs.ArrangeMachineGroups }),
  Rpc.make("DeleteMachineGroup", { payload: machineInputs.DeleteMachineGroup }),
  Rpc.make("CheckContainerUpdates", {
    payload: { machine: MachineId },
    success: Schema.NullOr(Schema.String),
  }),
  Rpc.make("WatchContainerLogs", {
    payload: {
      ...LogQuery.fields,
      overlap: Schema.optionalKey(LogOverlap),
      until: Schema.optionalKey(Schema.NonEmptyString),
    },
    success: LogPage,
    stream: true,
  }),
  Rpc.make("UpdateService", { payload: ServiceUpdate.fields, success: ContainerOutcome }),
  Rpc.make("MeasurePackageCaches", {
    payload: { machine: MachineId },
    success: PackageCacheResult,
  }),
  Rpc.make("CleanPackageCache", { payload: CacheChoice.fields, success: CacheCleanupResult }),
  Rpc.make("CleanContainers", { payload: CleanupSelection.fields, success: ContainerOutcome }),
  Rpc.make("ControlContainers", {
    payload: { ...ContainerControl.fields, expected: Schema.Array(ContainerMember) },
    success: ContainerOutcome,
  }),
  Rpc.make("WatchContainers", { success: Schema.Array(ContainerSnapshot), stream: true }),
  Rpc.make("WatchLiveReadings", { success: LiveReadings, stream: true }).annotate(Access, "user"),
  Rpc.make("ReadMachineReadings", {
    payload: { machineId: MachineId, range: ReadingRange },
    success: MachineReadings,
  }).annotate(Access, "user"),
  Rpc.make("ReadDiskReadings", {
    payload: { machineId: MachineId },
    success: Schema.Array(DiskReadings),
  }).annotate(Access, "user"),
  Rpc.make("ReadInstallation", { success: Installation }),
  Rpc.make("MeasureCopies", { payload: { machineId: MachineId }, success: CopyScan }),
  Rpc.make("WatchDiskUse", {
    payload: { machineId: MachineId },
    success: DiskUseState,
    stream: true,
  }),
  Rpc.make("MeasureDiskUse", { payload: { machineId: MachineId } }),
  Rpc.make("StopMeasuringDiskUse", { payload: { machineId: MachineId } }),
  Rpc.make("SetDiscoveryRoots", {
    payload: { machineId: MachineId, ...DiscoveryRootChange.fields },
    error: MachineNotFound,
  }),
  Rpc.make("SetSessionCollection", {
    payload: { machineId: MachineId, ...CollectionChange.fields },
    error: Schema.Union([MachineNotFound, SessionCollectionUnavailable]),
  }),
  Rpc.make("CreateRepositoryFolder", {
    payload: { machineId: MachineId, path: Schema.NonEmptyString },
    success: FolderOutcome,
    error: MachineNotFound,
  }),
  Rpc.make("ForgetCheckout", {
    payload: { machineId: MachineId, path: Schema.String, scannedAt: Schema.DateTimeUtc },
  }),
  Rpc.make("RemoveMachine", { payload: { machineId: MachineId }, error: MachineNotFound }),
  Rpc.make("UpdateAgent", {
    payload: { machineId: MachineId },
    error: Schema.Union([MachineNotFound, AgentNotUpdatable]),
  }),
  Rpc.make("CheckForUpdates", {
    success: Schema.Struct({ newerVersion: Schema.NullOr(Schema.String) }),
    error: UpdateCheckFailed,
  }),
  Rpc.make("ReviewSharedArchive", {
    payload: { machineId: MachineId, path: Schema.String },
    success: SharedArchivePage,
    error: MachineNotFound,
  }),
  Rpc.make("FindBorrowingClones", {
    payload: { machineId: MachineId, path: Schema.String },
    success: Schema.NullOr(CappedNames),
    error: MachineNotFound,
  }),
  Rpc.make("InspectCheckout", {
    payload: {
      localOnly: Schema.optionalKey(Schema.Boolean),
      machineId: MachineId,
      path: Schema.String,
      worktree: Schema.NullOr(Schema.String),
    },
    success: InspectionResult,
    error: MachineNotFound,
  }),
  Rpc.make("UpdatePolling", { payload: { patch: PollingPatch } }),
  Rpc.make("UpdateCleanup", { payload: { change: CleanupChange } }),
  Rpc.make("WatchTracing", { success: TraceStatus, stream: true }).annotate(
    Access,
    "signedInAdmin",
  ),
  Rpc.make("SetTracing", { payload: TraceSettings.fields, error: TraceReceiverMissing }).annotate(
    Access,
    "signedInAdmin",
  ),
  Rpc.make("UpdateAutomation", { payload: { patch: AutomationPatch } }),
  Rpc.make("UpdatePrice", { payload: { change: PriceChange } }).annotate(Access, "signedInAdmin"),
  Rpc.make("SetArchiveFolder", {
    payload: { machineId: MachineId, folder: Schema.NullOr(Schema.NonEmptyString) },
    error: Schema.Union([MachineNotFound, InvalidArchiveFolder]),
  }),
  Rpc.make("CreatePairingOffer", {
    payload: NewMachineSettings,
    success: PairingOffer,
    error: TailscaleServeUnavailable,
  }),
  Rpc.make("CreatePairingOfferFor", {
    payload: { machineId: MachineId },
    success: PairingOffer,
    error: Schema.Union([TailscaleServeUnavailable, MachineNotFound]),
  }),
  Rpc.make("ApproveMachine", {
    payload: {
      challenge: PairingRequest.fields.challenge,
      target: ApprovalTarget,
    },
    success: MachineApproval,
    error: Schema.Union([TailscaleServeUnavailable, MachineNotFound, MachineAlreadyApproved]),
  }),
).middleware(DashboardAuthentication);

export const ActivityRpcs = RpcGroup.make(
  Rpc.make("StartBatch", {
    payload: { request: BatchRequest },
    success: Schema.Struct({ batchId: BatchId }),
    error: Schema.Union([
      MachineNotFound,
      RepositoryNotFound,
      NothingToRun,
      NoCloneSource,
      Forbidden,
    ]),
  }).annotate(Access, "user"),
  Rpc.make("Cancel", { payload: { target: CancelTarget }, error: Forbidden }).annotate(
    Access,
    "user",
  ),
  Rpc.make("WatchRuns", { success: RunsSnapshot, stream: true }).annotate(Access, "user"),
  Rpc.make("WatchActivity", {
    payload: {
      filter: ActivityFilter,
      limit: ActivityLimit,
      before: Schema.optionalKey(Schema.DateTimeUtc),
    },
    success: ActivityPage,
    stream: true,
  }).annotate(Access, "user"),
  Rpc.make("WatchBatch", {
    payload: { batchId: BatchId },
    success: BatchDetail,
    error: BatchNotFound,
    stream: true,
  }).annotate(Access, "user"),
).middleware(DashboardAuthentication);

export const ConnectedDevice = Schema.Struct({
  id: Schema.String.check(Schema.isUUID()),
  label: Schema.String,
  connectedAt: Schema.String,
});

export const AccountRpcs = RpcGroup.make(
  Rpc.make("ListConnectedDevices", {
    payload: {},
    success: Schema.Array(ConnectedDevice),
  }).annotate(Access, "user"),
  Rpc.make("DisconnectDevice", {
    payload: { id: ConnectedDevice.fields.id },
    error: NotSignedIn,
  }).annotate(Access, "user"),
  Rpc.make("UpdateProfile", {
    payload: { displayName: DisplayName },
    success: User,
    error: Schema.Union([NotSignedIn, ManagedByProvider]),
  }).annotate(Access, "user"),
  Rpc.make("SetAvatar", {
    payload: {
      avatar: Schema.NullOr(UploadedImage),
    },
    success: User,
    error: Schema.Union([NotSignedIn, ManagedByProvider, InvalidImage]),
  }).annotate(Access, "user"),
  Rpc.make("SetPreferences", {
    payload: { patch: PreferencesPatch },
    success: Preferences,
    error: NotSignedIn,
  }).annotate(Access, "user"),
  Rpc.make("SetRepositoryLayout", {
    payload: { layout: RepositoryLayout, revision: Count },
    success: Schema.Struct({ revision: Count }),
    error: Schema.Union([NotSignedIn, RepositoryLayoutChanged]),
  }).annotate(Access, "user"),
  Rpc.make("ChangePassword", {
    payload: { currentPassword: PasswordAttempt, newPassword: Password },
    error: Schema.Union([NotSignedIn, WrongPassword, TooManyAttempts]),
  }).annotate(Access, "user"),
).middleware(DashboardAuthentication);

export const UserRpcs = RpcGroup.make(
  Rpc.make("WatchUsers", { success: Schema.Array(User), stream: true }),
  Rpc.make("CreateUser", {
    payload: {
      email: Email,
      displayName: DisplayName,
      role: Role,
      storageAllowanceBytes: Schema.optionalKey(StorageAllowance),
      password: Schema.NullOr(Password),
    },
    success: User,
    error: EmailTaken,
  }),
  Rpc.make("UpdateUser", {
    payload: {
      userId: UserId,
      email: Email,
      displayName: Schema.optionalKey(DisplayName),
      role: Role,
      storageAllowanceBytes: Schema.optionalKey(StorageAllowance),
    },
    error: Schema.Union([
      UserNotFound,
      EmailTaken,
      LastAdmin,
      RoleManagedByGroup,
      CannotChangeOwnRole,
    ]),
  }),
  Rpc.make("SetUserPassword", {
    payload: { userId: UserId, password: Password },
    error: UserNotFound,
  }),
  Rpc.make("UnlinkTailscale", {
    payload: { userId: UserId },
    error: Schema.Union([UserNotFound, OnlyWayToSignIn]),
  }),
  Rpc.make("DeleteUser", {
    payload: { userId: UserId },
    error: Schema.Union([UserNotFound, LastAdmin, ProjectsUnavailable]),
  }),
)
  .annotateRpcs(Access, "signedInAdmin")
  .middleware(DashboardAuthentication);

export const AuthenticationRpcs = RpcGroup.make(
  Rpc.make("WatchAuthSettings", { success: AuthSettingsView, stream: true }),
  Rpc.make("SetGravatar", { payload: { enabled: Schema.Boolean } }),
  Rpc.make("SetProviderIcon", {
    payload: { icon: Schema.NullOr(Schema.Uint8Array) },
    error: InvalidIcon,
  }),
  Rpc.make("SetOidcSettings", {
    payload: { patch: OidcInput },
    success: Schema.Struct({ setup: Schema.NullOr(Schema.String) }),
    error: ProviderRejected,
  }),
)
  .annotateRpcs(Access, "signedInAdmin")
  .middleware(DashboardAuthentication);

export { LibraryStorageUsage };

export const LibrarySettingsRpcs = RpcGroup.make(
  Rpc.make("ReadLibraryStorage", {
    payload: { userId: UserId },
    success: LibraryStorageUsage,
    error: UserNotFound,
  }).annotate(Access, "user"),
  Rpc.make("ReadLibraryUsage", { success: LibraryUsage }),
  Rpc.make("SetLibrarySettings", { payload: { settings: LibrarySettings } }),
).middleware(DashboardAuthentication);

export class BucketRejected extends Schema.TaggedError<
  BucketRejected,
  { readonly brand: unique symbol }
>()("BucketRejected", { message: Schema.String }) {}

export class BackupKeyLost extends Schema.TaggedError<
  BackupKeyLost,
  { readonly brand: unique symbol }
>()("BackupKeyLost", {}) {}

export const BackupRpcs = RpcGroup.make(
  Rpc.make("WatchBackups", { success: BackupStatus, stream: true }),
  Rpc.make("SetBackups", {
    payload: { settings: BackupInput, preserveSchedule: Schema.optionalKey(Schema.Boolean) },
    error: BucketRejected,
  }),
  Rpc.make("InspectBackupFolder", { success: BackupVolume, error: BucketRejected }),
  Rpc.make("SetBackupFolder", {
    payload: { drive: BackupVolume, policy: BackupPolicy },
    error: BucketRejected,
  }),
  Rpc.make("DisableBackupFolder"),
  Rpc.make("BackUpToFolder"),
  Rpc.make("SetBackupSchedule", { payload: { policy: BackupPolicy } }),
  Rpc.make("TurnOffBackups"),
  Rpc.make("BackUpNow"),
  Rpc.make("ShowBackupKey", {
    success: Schema.Struct({ secret: Schema.String, recipient: Schema.String }),
    error: BackupKeyLost,
  }),
  Rpc.make("SetBackupEncryption", {
    payload: { recipient: Schema.NullOr(Schema.String) },
    error: BackupKeyLost,
  }),
)
  .annotateRpcs(Access, "signedInAdmin")
  .middleware(DashboardAuthentication);

export class GithubRejected extends Schema.TaggedError<
  GithubRejected,
  { readonly brand: unique symbol }
>()("GithubRejected", { message: Schema.String }) {}

export const GithubProfile = Schema.NullOr(Schema.Struct({ login: Schema.NullOr(Schema.String) }));

export const GithubRpcs = RpcGroup.make(
  Rpc.make("WatchGithub", { success: Schema.NullOr(GithubStatus), stream: true }),
  Rpc.make("ConnectGithub", {
    payload: { owner: Schema.NullOr(GithubOwner), token: GithubToken },
    error: GithubRejected,
  }),
  Rpc.make("DisconnectGithub", { payload: { owner: GithubOwner } }),
  Rpc.make("ChangeIgnoredGithubOwners", { payload: IgnoredGithubOwnerChange }),
)
  .annotateRpcs(Access, "signedInAdmin")
  .add(
    Rpc.make("WatchGithubLogin", { success: GithubProfile, stream: true }).annotate(Access, "user"),
    Rpc.make("WatchPullRequests", {
      payload: PullRequestQuery.fields,
      success: PullRequestPage,
      stream: true,
    }).annotate(Access, "user"),
    Rpc.make("LinkGithub", {
      payload: { username: Schema.NullOr(Schema.String) },
      error: Schema.Union([NotSignedIn, GithubRejected]),
    }).annotate(Access, "user"),
  )
  .middleware(DashboardAuthentication);

export class SandboxKeyRejected extends Schema.TaggedError<
  SandboxKeyRejected,
  { readonly brand: unique symbol }
>()("SandboxKeyRejected", { message: Schema.String }) {}

export const SandboxRpcs = RpcGroup.make(
  Rpc.make("WatchRunnerPrices", { success: RunnerPrices, stream: true }),
  Rpc.make("UpdateRunnerPrice", { payload: { change: RunnerPriceChange } }),
  Rpc.make("WatchSandboxes", { success: CloudSandboxesStatus, stream: true }),
  Rpc.make("ConnectSandboxes", { payload: NewSandboxConnection, error: SandboxKeyRejected }),
  Rpc.make("DisconnectSandboxes", { payload: { provider: SandboxProvider } }),
  Rpc.make("PlaceSandboxes", { payload: { before: Schema.NullOr(MachineGroupId) } }),
)
  .annotateRpcs(Access, "signedInAdmin")
  .middleware(DashboardAuthentication);

export class TailscaleRejected extends Schema.TaggedError<
  TailscaleRejected,
  { readonly brand: unique symbol }
>()("TailscaleRejected", { message: Schema.String }) {}

export const TailscaleRpcs = RpcGroup.make(
  Rpc.make("WatchTailscale", {
    success: Schema.NullOr(TailscaleStatus),
    stream: true,
  }),
  Rpc.make("ConnectTailscale", {
    payload: { clientSecret: TailscaleClientSecret },
    error: TailscaleRejected,
  }),
  Rpc.make("DisconnectTailscale"),
  Rpc.make("ChangeIgnoredTailscaleDevices", { payload: IgnoredTailscaleDeviceChange }),
)
  .annotateRpcs(Access, "signedInAdmin")
  .middleware(DashboardAuthentication);

export const ProjectWatchRpcs = RpcGroup.make(WatchProjects.annotate(Access, "user")).middleware(
  ClientAuthentication,
);

export class DashboardRpcs extends FleetRpcs.merge(
  ProjectWatchRpcs,
  ApprovalRpcs,
  ActivityRpcs,
  AccountRpcs,
  UserRpcs,
  AuthenticationRpcs,
  LibrarySettingsRpcs,
  BackupRpcs,
  GithubRpcs,
  SandboxRpcs,
  TailscaleRpcs,
  T3ProjectRpcs,
) {}
