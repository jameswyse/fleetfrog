import { Schema } from "effect";
import { Rpc, RpcGroup } from "effect/rpc";

import { ActionOutcome } from "../domain/action.ts";
import { BatchId } from "../domain/activity.ts";
import { trashDays } from "../domain/automation.ts";
import { Operation } from "../domain/checkout.ts";
import { CleanupItem } from "../domain/containerCleanup.ts";
import { Count } from "../domain/count.ts";
import { SessionId } from "../domain/history.ts";
import { ApprovalAction } from "../domain/hubEvent.ts";
import { MachineId } from "../domain/machine.ts";
import { MachinePurpose } from "../domain/machineFeature.ts";
import { CacheReport, PackageCache } from "../domain/packageCaches.ts";
import { RepositoryKey } from "../domain/repositoryIdentity.ts";
import { ServiceChange } from "../domain/serviceUpdate.ts";
import { RemoteCheck } from "../domain/trash.ts";
import { LibraryKindName } from "../library/libraryItem.ts";
import { Id } from "../projects/projectFields.ts";
import { DraftChange, ItemName, SkillItem, VersionNumber } from "../skills/skillSet.ts";
import { PairingDetails } from "./adminSettings.ts";
import { Changes } from "./changeTopic.ts";
import { ClientAuthentication } from "./clientRpcs.ts";
import { ApprovalInput, SettingReview } from "./settingApproval.ts";
import { T3SyncReview } from "./t3ProjectUpdate.ts";

export const approvalPath = <const Id extends string>(id: Id) => `/approve/${id}` as const;

export const longestAskingReason = 280;

export const AskingReason = Schema.Trim.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(longestAskingReason),
  Schema.isPattern(/^[^\p{C}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u{2800}]+$/u, {
    description: "one line of plain text without invisible characters",
  }),
);

export const FoundKind = Schema.Literals([
  "UnpushedBranch",
  "CommitOnNoBranch",
  "ChangedFile",
  "NewFile",
  "IgnoredFile",
  "Stash",
  "UnpushedTag",
  "TrashedBranch",
  "TrashedStash",
  "Cache",
]);
export type FoundKind = typeof FoundKind.Type;

export const FoundItems = Schema.Struct({
  kind: FoundKind,
  items: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      commits: Schema.optionalKey(Count),
      sizeBytes: Schema.optionalKey(Count),
      isNew: Schema.Boolean,
    }),
  ),
  total: Count,
});
export type FoundItems = typeof FoundItems.Type;

const folder = {
  machineId: MachineId,
  machine: Schema.String,
  repositoryKey: RepositoryKey,
  path: Schema.String,
};

const inspectedFolder = {
  ...folder,
  lost: Schema.Array(FoundItems),
  caches: Schema.NullOr(FoundItems),
  changedSinceAsked: Schema.Boolean,
};

const borrowingClones = Schema.optionalKey(
  Schema.Struct({ items: Schema.Array(Schema.String), total: Count }),
);

export const TrashedItem = Schema.Struct({
  kind: Schema.Literals(["Checkout", "Branch", "Stash"]),
  name: Schema.String,
  machine: Schema.String,
  repository: Schema.String,
  branch: Schema.NullOr(Schema.String),
  folder: Schema.NullOr(Schema.String),
  commit: Schema.NullOr(Schema.String),
  sizeBytes: Schema.NullOr(Count),
  trashedAt: Schema.DateTimeUtc,
  worktrees: Schema.Array(Schema.String),
});
export type TrashedItem = typeof TrashedItem.Type;

export const ApprovalFindings = Schema.TaggedUnion({
  ChangeSettings: SettingReview,
  ClearRebuildable: {
    machine: Schema.String,
    items: Schema.Array(
      Schema.Struct({ path: Schema.String, bytes: Count, folders: Schema.Array(Schema.String) }),
    ),
  },
  Trash: {
    ...folder,
    caches: FoundItems,
    borrowingClones,
    linkedWorktrees: Count,
    emptyTrashDays: Schema.NullOr(Count),
    changedSinceAsked: Schema.Boolean,
  },
  DeleteCopy: {
    ...inspectedFolder,
    borrowingClones,
    sizeBytes: Count,
    remote: RemoteCheck,
    unpushedCommits: Count,
    submodules: Count,
    brokenWorktrees: Count,
    operation: Schema.NullOr(Operation),
  },
  RemoveWorktree: {
    ...inspectedFolder,
    branch: Schema.NullOr(Schema.String),
    changes: Schema.Array(FoundItems),
    changesGoTo: Schema.Literals(["Stash", "Trash"]),
    detachedCommits: Count,
    locked: Schema.NullOr(Schema.String),
    missing: Schema.NullOr(Schema.Struct({ parentMissing: Schema.Boolean })),
  },
  UpdateService: ServiceChange.fields,
  CleanPackageCache: { cache: PackageCache },
  SyncToT3Code: T3SyncReview.fields,
  PublishSkills: {
    after: Schema.NullOr(VersionNumber),
    changes: Schema.Array(
      Schema.Struct({
        name: ItemName,
        before: Schema.NullOr(SkillItem),
        after: Schema.NullOr(SkillItem),
        editedAt: DraftChange.fields.editedAt,
        editedBy: DraftChange.fields.editedBy,
      }),
    ),
  },
  CleanContainers: { items: Schema.NonEmptyArray(CleanupItem) },
  DeleteArchive: {
    machine: Schema.String,
    items: Schema.Array(
      Schema.Struct({
        id: Schema.String,
        path: Schema.String,
        source: Schema.String,
        archivedAt: Schema.DateTimeUtc,
        storedBytes: Count,
        matchingCopy: Schema.Boolean,
        checkoutMachines: Schema.Array(Schema.String),
      }),
    ),
  },
  EmptyTrash: {
    items: Schema.Array(TrashedItem),
    alreadyGone: Count,
  },
  EmptyTrashAutomatically: {
    days: Schema.Literals(trashDays),
    was: Schema.NullOr(Schema.Literals(trashDays)),
    now: Schema.Array(TrashedItem),
    held: Schema.Array(TrashedItem),
    soon: Schema.Array(Schema.Struct({ ...TrashedItem.fields, goesAt: Schema.DateTimeUtc })),
    later: Count,
    offline: Schema.Array(Schema.String),
    repositoriesOff: Schema.Array(Schema.String),
    changedSinceAsked: Schema.Boolean,
  },
  RemoveMachine: {
    machine: Schema.String,
    hostname: Schema.String,
    online: Schema.Boolean,
    lastSeenAt: Schema.NullOr(Schema.DateTimeUtc),
    purpose: Schema.NullOr(MachinePurpose),
    group: Schema.NullOr(Schema.String),
    links: Schema.Array(Schema.String),
    repoFolders: Schema.Array(Schema.String),
    archiveFolder: Schema.NullOr(Schema.String),
    changedSinceAsked: Schema.Boolean,
    copies: Count,
    repositories: Count,
  },
  Discard: {
    ...folder,
    branch: Schema.NullOr(Schema.String),
    switchTo: Schema.NullOr(Schema.String),
    files: Schema.Array(
      Schema.Struct({
        path: Schema.String,
        kind: Schema.Literals([
          "Added",
          "Changed",
          "Deleted",
          "Renamed",
          "Untracked",
          "UntrackedFolder",
        ]),
        isNew: Schema.Boolean,
      }),
    ),
    untrackedKept: Count,
    unpushedCommits: Count,
  },
  DeleteProject: {
    projectId: Id,
    openProblems: Schema.Array(Schema.String),
    closedProblems: Count,
    links: Schema.Array(Schema.String),
    references: Schema.Array(Schema.String),
    items: Count,
  },
  DeleteRecord: {
    projectId: Id,
    recordId: Id,
    project: Schema.String,
    reports: Count,
    updateTexts: Schema.optionalKey(Schema.Array(Schema.String)),
    mergedTitles: Schema.optionalKey(Schema.Array(Schema.String)),
    recordedAt: Schema.String,
  },
  DeleteSession: {
    session: SessionId,
    title: Schema.NullOr(Schema.String),
    startedAt: Schema.NullOr(Schema.String),
    copies: Count,
    subagents: Count,
    events: Count,
  },
  DeleteLibraryComment: { item: Id, version: Schema.NullOr(Count), text: Schema.String },
  DeleteLibraryVersion: {
    item: Id,
    version: Count,
    files: Schema.Array(Schema.Struct({ path: Schema.String, size: Count })),
    remaining: Schema.Array(Count),
  },
  DeleteLibraryItem: {
    item: Id,
    versions: Schema.Array(
      Schema.Struct({
        version: Schema.Int,
        kind: LibraryKindName,
        file: Schema.String,
        files: Count,
        size: Count,
        trashed: Schema.Boolean,
        isNew: Schema.Boolean,
      }),
    ),
  },
});
export type ApprovalFindings = typeof ApprovalFindings.Type;

const asked = {
  action: ApprovalAction,
  name: Schema.String,
  machine: Schema.NullOr(Schema.String),
  client: Schema.NullOr(Schema.String),
};

const approved = {
  ...asked,
  decidedAt: Schema.DateTimeUtc,
  revision: Schema.NullOr(Schema.String),
};

export const Approval = Schema.TaggedUnion({
  Missing: {},
  Waiting: {
    ...asked,
    providerSetup: Schema.optionalKey(Schema.String),
    reason: Schema.NullOr(Schema.String),
    requestedAt: Schema.DateTimeUtc,
    expiresAt: Schema.DateTimeUtc,
    revision: Schema.String,
    findings: Schema.NullOr(ApprovalFindings),
    checking: Schema.Boolean,
    problem: Schema.NullOr(Schema.String),
  },
  Running: { ...approved, batchId: Schema.NullOr(BatchId) },
  Finished: {
    cache: Schema.optionalKey(CacheReport),
    cleanup: Schema.optionalKey(
      Schema.Struct({
        kind: CleanupItem.fields.kind,
        deleted: Schema.Array(Schema.String),
        notDeleted: Schema.Array(Schema.String),
        unknown: Schema.Array(Schema.String),
        problem: Schema.NullOr(Schema.String),
      }),
    ),
    pairing: Schema.optionalKey(PairingDetails),
    tokenCreated: Schema.optionalKey(Schema.Literal(true)),
    ...approved,
    batchId: Schema.NullOr(BatchId),
    outcome: Schema.NullOr(ActionOutcome),
    done: Count,
    kept: Count,
  },
  Declined: { ...asked, decidedAt: Schema.DateTimeUtc },
  Expired: { ...asked, expiresAt: Schema.DateTimeUtc },
});
export type Approval = typeof Approval.Type;
export type WaitingApproval = typeof Approval.cases.Waiting.Type;

export class SettingRejected extends Schema.TaggedError<
  SettingRejected,
  { readonly brand: unique symbol }
>()("SettingRejected", {
  message: Schema.String,
}) {}

export const ApprovalRpcs = RpcGroup.make(
  Rpc.make("WatchApproval", { payload: { id: Schema.String }, success: Approval, stream: true }),
  Rpc.make("Approve", {
    payload: ApprovalInput,
    error: SettingRejected,
    success: Approval,
  }).annotate(Changes, ["saves", "sessions", "skills"]),
  Rpc.make("Decline", { payload: { id: Schema.String }, success: Approval }).annotate(Changes, [
    "skills",
  ]),
).middleware(ClientAuthentication);
