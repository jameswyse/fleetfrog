import { Schema } from "effect";

import {
  actionTiers,
  ActionKind,
  ActionOutcome,
  ActionRequest,
  OutcomeKind,
  requestTier,
  TargetedRequest,
} from "./action.ts";
import { ChangedFile } from "./checkout.ts";
import { Count } from "./count.ts";
import { CleanupTarget } from "./diskUse.ts";
import { GithubClonePath } from "./github.ts";
import { ActivityKind, HubEvent, OwnerDetail } from "./hubEvent.ts";
import { MachineId } from "./machine.ts";
import { RepositoryKey } from "./repositoryIdentity.ts";
import { UserId } from "./user.ts";

import type { Tier } from "./action.ts";

export const BatchId = Schema.String.pipe(Schema.check(Schema.isUUID()), Schema.brand("BatchId"));
export type BatchId = typeof BatchId.Type;

export const RunId = Schema.String.pipe(Schema.check(Schema.isUUID()), Schema.brand("RunId"));
export type RunId = typeof RunId.Type;

export const maximumBatchRuns = 1000;

export const maximumGroupNameLength = 100;

const GroupName = Schema.String.check(Schema.isMaxLength(maximumGroupNameLength));

export const ActionScope = Schema.TaggedUnion({
  Checkout: { machineId: MachineId, path: Schema.String },
  Repository: { repositoryKey: RepositoryKey },
  Repositories: {
    groupName: GroupName,
    repositoryKeys: Schema.NonEmptyArray(RepositoryKey).check(Schema.isMaxLength(maximumBatchRuns)),
  },
  Machine: { machineId: MachineId },
  All: {},
});
export type ActionScope = typeof ActionScope.Type;

const CloneTarget = Schema.Struct({
  machineId: MachineId,
  destination: Schema.NonEmptyString,
});

const CloneTargets = Schema.NonEmptyArray(CloneTarget).check(Schema.isMaxLength(maximumBatchRuns));

export const GitGuard = Schema.Struct({
  repositoryKey: RepositoryKey,
  branch: Schema.NullOr(Schema.String),
  commit: Schema.NullOr(Schema.String),
  upstream: Schema.optionalKey(Schema.String),
  changes: Schema.optionalKey(
    Schema.Struct({
      changed: Schema.Array(ChangedFile),
      untracked: Schema.Array(Schema.String),
    }),
  ),
});
export type GitGuard = typeof GitGuard.Type;

export const TargetedRun = Schema.Struct({
  machineId: MachineId,
  request: TargetedRequest,
  guard: Schema.optionalKey(GitGuard),
});
export type TargetedRun = typeof TargetedRun.Type;

export const RepositoryClone = Schema.Struct({
  repositoryKey: RepositoryKey,
  machineId: MachineId,
  destination: Schema.NonEmptyString,
});
export type RepositoryClone = typeof RepositoryClone.Type;

export const CleanupWorktree = Schema.Struct({
  ...ActionRequest.cases.RemoveWorktree.fields,
  deleteBranch: Schema.Null,
  discardChanges: Schema.Literal(false),
});

export const CleanupRun = Schema.Struct({
  machineId: MachineId,
  target: CleanupTarget,
  request: Schema.Union([
    CleanupWorktree,
    Schema.Struct({ ...ActionRequest.cases.Trash.fields, removeCaches: Schema.Literal(false) }),
    ActionRequest.cases.ClearRebuildable,
  ]),
});
export type CleanupRun = typeof CleanupRun.Type;

export function cleanupPath({ request }: CleanupRun) {
  return request._tag === "RemoveWorktree" ? request.worktree : request.path;
}

export const BatchRequest = Schema.TaggedUnion({
  CleanUp: {
    batchId: BatchId,
    runs: Schema.NonEmptyArray(CleanupRun).check(
      Schema.isMaxLength(maximumBatchRuns),
      Schema.makeFilter(
        (runs) =>
          new Set(runs.map((run) => JSON.stringify([run.machineId, cleanupPath(run)]))).size ===
            runs.length || "Choose each folder once.",
      ),
    ),
  },
  Fetch: { scope: ActionScope },
  Pull: {
    scope: ActionScope,
    cleanOnly: Schema.optionalKey(Schema.Literal(true)),
    targets: Schema.NonEmptyArray(
      Schema.Struct({ machineId: MachineId, repositoryKey: RepositoryKey, path: Schema.String }),
    ),
  },
  Clone: {
    repositoryKey: RepositoryKey,
    targets: CloneTargets,
  },
  CloneGithub: {
    path: GithubClonePath,
    targets: CloneTargets,
  },
  CloneRepositories: {
    groupName: GroupName,
    clones: Schema.NonEmptyArray(RepositoryClone).check(Schema.isMaxLength(maximumBatchRuns)),
  },
  Targeted: {
    runs: Schema.NonEmptyArray(TargetedRun).check(
      Schema.isMaxLength(maximumBatchRuns),
      Schema.makeFilter(
        ([first, ...rest]) =>
          rest.every(({ request }) => request._tag === first.request._tag) ||
          "Every run in a batch must be the same kind of action.",
      ),
    ),
  },
});
export type BatchRequest = typeof BatchRequest.Type;

export const BatchKind = Schema.Literals([...ActionKind.literals, "CleanUp"]);
export type BatchKind = typeof BatchKind.Type;
export const batchTiers = { ...actionTiers, CleanUp: "cleanup" } as const;

export function batchKind(request: BatchRequest): BatchKind {
  if (request._tag === "Targeted") {
    return request.runs[0].request._tag;
  }

  return request._tag === "CloneRepositories" || request._tag === "CloneGithub"
    ? "Clone"
    : request._tag;
}

export function batchTier(request: BatchRequest): Tier {
  if (
    request._tag === "Targeted" &&
    request.runs.some((run) => requestTier(run.request) === "cleanup")
  ) {
    return "cleanup";
  }

  return batchTiers[batchKind(request)];
}

export const BatchScope = Schema.TaggedUnion({
  Checkout: { machineName: Schema.String, repositoryName: Schema.String, path: Schema.String },
  Repository: { repositoryName: Schema.String },
  Group: { groupName: Schema.String, repositories: Count },
  Machine: { machineName: Schema.String },
  All: {},
});
export type BatchScope = typeof BatchScope.Type;

export const RunState = Schema.TaggedUnion({
  Queued: {},
  Running: { startedAt: Schema.DateTimeUtc, progress: Schema.NullOr(Schema.String) },
  Finished: {
    startedAt: Schema.NullOr(Schema.DateTimeUtc),
    finishedAt: Schema.DateTimeUtc,
    outcome: ActionOutcome,
  },
});
export type RunState = typeof RunState.Type;

export const ActionRun = Schema.Struct({
  id: RunId,
  batchId: BatchId,
  machineId: MachineId,
  machineName: Schema.String,
  repositoryKey: Schema.NullOr(RepositoryKey),
  repositoryName: Schema.String,
  path: Schema.String,
  request: ActionRequest,
  state: RunState,
});
export type ActionRun = typeof ActionRun.Type;

export function canCancel({ state, request }: ActionRun) {
  return (
    state._tag === "Queued" ||
    (state._tag === "Running" &&
      (request._tag === "Fetch" || request._tag === "Pull" || request._tag === "Clone"))
  );
}

export const RunCounts = Schema.Struct({
  Queued: Count,
  Running: Count,
  Succeeded: Count,
  Failed: Count,
  Skipped: Count,
  Cancelled: Count,
  Interrupted: Count,
  MachineOffline: Count,
});
export type RunCounts = typeof RunCounts.Type;
export type RunStatus = keyof RunCounts;

export const Person = Schema.Struct({
  userId: UserId,
  name: Schema.String,
  viaClient: Schema.optionalKey(Schema.Literal(true)),
});
export type Person = typeof Person.Type;

const Automation = Schema.Struct({ automatic: Schema.Literal(true), name: Schema.String });

export const Actor = Schema.NullOr(Schema.Union([Person, Automation]));
export type Actor = typeof Actor.Type;

export const fleetFrog: Actor = { automatic: true, name: "FleetFrog" };

export const ActionBatch = Schema.Struct({
  id: BatchId,
  kind: BatchKind,
  scope: BatchScope,
  requestedAt: Schema.DateTimeUtc,
  finishedAt: Schema.NullOr(Schema.DateTimeUtc),
  counts: RunCounts,
  machineNames: Schema.Array(Schema.String),
  requestedBy: Actor,
  clientLabel: Schema.optionalKey(Schema.String),
});
export type ActionBatch = typeof ActionBatch.Type;

export const RunDetail = Schema.Struct({
  run: ActionRun,
  output: Schema.Array(Schema.String),
});
export type RunDetail = typeof RunDetail.Type;

export const BatchDetail = Schema.Struct({
  batch: ActionBatch,
  runs: Schema.Array(RunDetail),
});
export type BatchDetail = typeof BatchDetail.Type;

export const ActivityEntry = Schema.TaggedUnion({
  Batch: { batch: ActionBatch },
  Event: {
    at: Schema.DateTimeUtc,
    event: HubEvent,
    by: Actor,
    detail: Schema.NullOr(OwnerDetail),
  },
});
export type ActivityEntry = typeof ActivityEntry.Type;

const activityFilterLimit = 500;

export const activityLimit = 1000;

export const ActivityLimit = Schema.Int.check(
  Schema.isBetween({ minimum: 1, maximum: activityLimit }),
);

export const ActivityFilter = Schema.Struct({
  machineIds: Schema.Array(MachineId).check(Schema.isMaxLength(activityFilterLimit)),
  repositoryKeys: Schema.Array(RepositoryKey).check(Schema.isMaxLength(activityFilterLimit)),
  outcomes: Schema.Array(OutcomeKind).check(Schema.isMaxLength(activityFilterLimit)),
  kinds: Schema.Array(ActivityKind).check(Schema.isMaxLength(activityFilterLimit)),
  userIds: Schema.Array(UserId).check(Schema.isMaxLength(activityFilterLimit)),
});
export type ActivityFilter = typeof ActivityFilter.Type;

export const everyActivity: ActivityFilter = {
  machineIds: [],
  repositoryKeys: [],
  outcomes: [],
  kinds: [],
  userIds: [],
};

export const ActivityPage = Schema.Struct({
  entries: Schema.Array(ActivityEntry),
  hasMore: Schema.Boolean,
});
export type ActivityPage = typeof ActivityPage.Type;

export const RunsSnapshot = Schema.Struct({
  activeBatches: Schema.Array(ActionBatch),
  active: Schema.Array(ActionRun),
  latest: Schema.Array(ActionRun),
});
export type RunsSnapshot = typeof RunsSnapshot.Type;

export const activityRetentionDays = 365;
