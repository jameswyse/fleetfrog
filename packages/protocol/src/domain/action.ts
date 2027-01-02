import { Schema } from "effect";

import { Operation } from "./checkout.ts";
import { Count } from "./count.ts";
import { BuildFolder } from "./diskUse.ts";
import { maximumReportedItems, ReportedList, ReportedText } from "./reported.ts";
import { RepositoryKey } from "./repositoryIdentity.ts";
import { SharedRecord } from "./sharedArchive.ts";
import { TrashId } from "./trash.ts";

export const Tier = Schema.Literals([
  "git",
  "cleanup",
  "update",
  "sessions",
  "containers",
  "container-control",
  "container-cleanup",
  "send",
  "receive",
  "management",
]);
export type Tier = typeof Tier.Type;

const RefName = Schema.String.check(
  Schema.isMaxLength(1024),
  Schema.makeFilter((name) => /^[^\s\p{C}-][^\s\p{C}]*$/u.test(name) || "must be a ref name"),
);

const maximumListedItems = 1000;

export const BranchAtCommit = Schema.Struct({ name: RefName, sha: Schema.String });

export const TrashTarget = Schema.TaggedUnion({
  Branch: { path: Schema.String, ref: RefName },
  Stash: { path: Schema.String, ref: RefName },
  Checkout: { id: TrashId },
});
export type TrashTarget = typeof TrashTarget.Type;

export const ActionRequest = Schema.TaggedUnion({
  Fetch: { path: Schema.String },
  Pull: { path: Schema.String, repositoryKey: RepositoryKey },
  FastForward: {
    path: Schema.String,
    repositoryKey: RepositoryKey,
    branch: BranchAtCommit,
    upstream: RefName,
  },
  Clone: { url: Schema.String, destination: Schema.String },
  Switch: {
    path: Schema.String,
    branch: RefName,
    stashChanges: Schema.Boolean,
    discardChanges: Schema.Boolean,
  },
  Stash: { path: Schema.String },
  Discard: { path: Schema.String },
  DeleteBranches: {
    path: Schema.String,
    branches: Schema.NonEmptyArray(BranchAtCommit).check(Schema.isMaxLength(maximumListedItems)),
  },
  RemoveWorktree: {
    path: Schema.String,
    worktree: Schema.String,
    deleteBranch: Schema.NullOr(BranchAtCommit),
    fingerprint: Schema.String,
    discardChanges: Schema.Boolean,
  },
  DropStashes: {
    path: Schema.String,
    stashes: Schema.NonEmptyArray(Schema.Struct({ index: Count, sha: Schema.String })).check(
      Schema.isMaxLength(maximumListedItems),
    ),
  },
  ShareArchive: { path: Schema.NonEmptyString, fingerprint: Schema.NonEmptyString },
  DeleteArchive: { record: SharedRecord },
  RestoreArchive: { path: Schema.NonEmptyString, record: SharedRecord },
  Archive: { path: Schema.String },
  Unarchive: { path: Schema.String },
  ClearRebuildable: {
    path: Schema.NonEmptyString,
    folders: Schema.NonEmptyArray(BuildFolder).check(Schema.isMaxLength(maximumReportedItems)),
  },
  Trash: { path: Schema.String, fingerprint: Schema.String, removeCaches: Schema.Boolean },
  Delete: {
    path: Schema.String,
    fingerprint: Schema.String,
    discardUniqueWork: Schema.Boolean,
  },
  Restore: { target: TrashTarget },
  Purge: { target: TrashTarget },
});
export type ActionRequest = typeof ActionRequest.Type;

export const ActionKind = Schema.Literals([
  "Fetch",
  "Pull",
  "FastForward",
  "Clone",
  "Switch",
  "Stash",
  "Discard",
  "DeleteBranches",
  "RemoveWorktree",
  "DropStashes",
  "ShareArchive",
  "DeleteArchive",
  "RestoreArchive",
  "Archive",
  "Unarchive",
  "ClearRebuildable",
  "Trash",
  "Delete",
  "Restore",
  "Purge",
]);
export type ActionKind = typeof ActionKind.Type;

export const actionTiers = {
  Fetch: "git",
  Pull: "git",
  FastForward: "git",
  Clone: "git",
  Switch: "git",
  Stash: "git",
  Discard: "cleanup",
  DeleteBranches: "cleanup",
  RemoveWorktree: "cleanup",
  DropStashes: "cleanup",
  ShareArchive: "cleanup",
  DeleteArchive: "cleanup",
  RestoreArchive: "cleanup",
  Archive: "cleanup",
  Unarchive: "cleanup",
  ClearRebuildable: "cleanup",
  Trash: "cleanup",
  Delete: "cleanup",
  Restore: "cleanup",
  Purge: "cleanup",
} as const satisfies Record<ActionRequest["_tag"], Tier>;

export function requestTier(request: ActionRequest): Tier {
  return request._tag === "Switch" && request.discardChanges
    ? "cleanup"
    : actionTiers[request._tag];
}

export const TargetedRequest = Schema.Union([
  ActionRequest.cases.FastForward,
  ActionRequest.cases.Switch,
  ActionRequest.cases.Stash,
  ActionRequest.cases.Discard,
  ActionRequest.cases.DeleteBranches,
  ActionRequest.cases.RemoveWorktree,
  ActionRequest.cases.DropStashes,
  ActionRequest.cases.ShareArchive,
  ActionRequest.cases.DeleteArchive,
  ActionRequest.cases.RestoreArchive,
  ActionRequest.cases.Archive,
  ActionRequest.cases.Unarchive,
  ActionRequest.cases.Trash,
  ActionRequest.cases.Delete,
  ActionRequest.cases.Restore,
  ActionRequest.cases.Purge,
]);
export type TargetedRequest = typeof TargetedRequest.Type;

const ReportedPermissions = Schema.Struct({
  repositories: Schema.optionalKey(Schema.Boolean),
  "t3-projects": Schema.optionalKey(Schema.Boolean),
  skills: Schema.optionalKey(Schema.Boolean),
  "library-folders": Schema.optionalKey(Schema.Boolean),
});

export const AgentCapabilities = Schema.Struct({
  settings: Schema.optionalKey(
    Schema.Struct({
      revision: Schema.String,
      hasSend: Schema.Boolean,
      hasReceive: Schema.Boolean,
      hasLibrary: Schema.optionalKey(Schema.Boolean),
    }),
  ),
  historyTools: Schema.optionalKey(Schema.Array(Schema.String)),
  allowedTiers: Schema.Array(Tier),
  permissions: Schema.optionalKey(ReportedPermissions),
  policyReadable: Schema.Boolean,
  updatesItself: Schema.Boolean,
  refreshesLimits: Schema.optionalKey(Schema.Boolean),
  reportsContainers: Schema.optionalKey(Schema.Boolean),
  controlsContainers: Schema.optionalKey(Schema.Boolean),
  cleansContainers: Schema.optionalKey(Schema.Boolean),
  cleansPackageCaches: Schema.optionalKey(Schema.Boolean),
  readsContainerLogs: Schema.optionalKey(Schema.Boolean),
  updatesServices: Schema.optionalKey(Schema.Boolean),
  checksContainerUpdates: Schema.optionalKey(Schema.Boolean),
  reportsLiveUsage: Schema.optionalKey(Schema.Boolean),
  pacesGitStatus: Schema.optionalKey(Schema.Boolean),
  measuresDiskUse: Schema.optionalKey(Schema.Boolean),
  checksGitState: Schema.optionalKey(Schema.Boolean),
  checksDiscard: Schema.optionalKey(Schema.Boolean),
  fastForwardsBranches: Schema.optionalKey(Schema.Boolean),
  deletesArchives: Schema.optionalKey(Schema.Boolean),
  sharedArchive: Schema.optionalKey(Schema.Boolean),
  findsBorrowingClones: Schema.optionalKey(Schema.Boolean),
  clearsRebuildable: Schema.optionalKey(Schema.Boolean),
  sendsProjectFiles: Schema.optionalKey(Schema.Boolean),
  checksCleanup: Schema.optionalKey(Schema.Boolean),
  menuBarVisible: Schema.optionalKey(Schema.Boolean),
  linkGroup: Schema.optionalKey(Schema.String),
  libraryFolders: Schema.optionalKey(ReportedList(ReportedText)),
});
export type AgentCapabilities = typeof AgentCapabilities.Type;

export function supportedHistoryTools(capabilities: AgentCapabilities): readonly string[] {
  return capabilities.historyTools ?? ["codex", "claude-code"];
}

export const SkipReason = Schema.TaggedUnion({
  Detached: {},
  NoCommits: {},
  NoUpstream: {},
  UpstreamGone: {},
  UncommittedChanges: { files: Count },
  UnpushedCommits: { commits: Count },
  OperationInProgress: { operation: Operation },
  NothingToStash: {},
  NoChanges: {},
  AlreadyOnBranch: {},
  BranchInUse: {},
  NoSuchBranch: {},
  BranchChanged: { branch: ReportedText },
  BranchCheckedOut: { branch: ReportedText },
  DefaultBranch: { branch: ReportedText },
  BranchExists: { branch: ReportedText },
  NotInTrash: {},
  NoArchiveFolder: {},
  NoSuchWorktree: {},
  StashesChanged: {},
  NoSuchStash: {},
  HasWorktrees: { count: Count },
  IsWorktree: {},
  DestinationTaken: { path: ReportedText },
  DestinationsClash: { path: ReportedText },
  UnreachableCommits: { commits: Count },
  IgnoredFiles: { files: Count },
  CheckoutUnavailable: {},
  ChangedSinceInspection: {},
  UniqueWork: {},
  NotAllowed: { tier: Tier },
  AgentOutdated: {},
  RepositoriesOff: {},
});
export type SkipReason = typeof SkipReason.Type;

export const ActionResult = Schema.TaggedUnion({
  Fetched: {},
  FastForwarded: { commits: Count },
  UpToDate: {},
  Cloned: {},
  Switched: {
    branch: ReportedText,
    stashedFiles: Count,
    savedCommits: Count,
    discardedFiles: Count,
  },
  Stashed: { files: Count },
  Discarded: { files: Count },
  BranchesDeleted: {
    branches: Count,
    skipped: ReportedList(Schema.Struct({ branch: ReportedText, reason: SkipReason })),
  },
  SharedArchived: { record: SharedRecord },
  Archived: {
    path: ReportedText,
    worktrees: ReportedList(Schema.Struct({ from: ReportedText, to: ReportedText })),
  },
  Unarchived: {
    path: ReportedText,
    worktrees: ReportedList(Schema.Struct({ from: ReportedText, to: ReportedText })),
  },
  WorktreeRemoved: {
    branchDeleted: Schema.Boolean,
    stashedFiles: Count,
    discardedFiles: Count,
    savedCommits: Count,
    deletedIgnored: Count,
  },
  StashesDropped: {
    stashes: Count,
    missing: Count,
  },
  RebuildableCleared: {},
  Trashed: { freedBytes: Count },
  Deleted: {},
  Restored: {
    path: Schema.NullOr(ReportedText),
    branch: Schema.NullOr(ReportedText),
  },
  ArchiveDeleted: { alreadyGone: Schema.Boolean },
  Purged: {},
});
export type ActionResult = typeof ActionResult.Type;

export const ActionOutcome = Schema.TaggedUnion({
  Succeeded: { result: ActionResult },
  Failed: { message: ReportedText },
  Skipped: { reason: SkipReason },
  Cancelled: {},
  Interrupted: {},
  MachineOffline: {},
});
export type ActionOutcome = typeof ActionOutcome.Type;
export type OutcomeKind = ActionOutcome["_tag"];

export const OutcomeKind = Schema.Literals([
  "Succeeded",
  "Failed",
  "Skipped",
  "Cancelled",
  "Interrupted",
  "MachineOffline",
]);

export const ActionUpdate = Schema.TaggedUnion({
  Started: {},
  Progress: { line: ReportedText },
  Finished: { outcome: ActionOutcome, output: ReportedList(ReportedText) },
});
export type ActionUpdate = typeof ActionUpdate.Type;
