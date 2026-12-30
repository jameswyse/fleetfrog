import { Schema } from "effect";

import { PullRequest } from "../domain/checkout.ts";
import { Count } from "../domain/count.ts";
import { GithubPath } from "../domain/github.ts";
import { MachineId } from "../domain/machine.ts";
import { PullRequestSort } from "../domain/preferences.ts";
import { RepositoryKey } from "../domain/repositoryIdentity.ts";
import { FolderSession, LocalWorkQuery } from "./localWork.ts";

export const PullRequestQuery = Schema.Struct({
  ...LocalWorkQuery.fields,
  sort: Schema.optionalKey(PullRequestSort),
  groupByRepo: Schema.optionalKey(Schema.Boolean),
  filter: Schema.Literals(["personal", "all"]),
});
export type PullRequestQuery = typeof PullRequestQuery.Type;

export const PullRequestCopy = Schema.Struct({
  repository: RepositoryKey,
  machine: MachineId,
  name: Schema.String,
  path: Schema.String,
  parked: Schema.NullOr(Schema.Boolean),
  awaitingScan: Schema.Boolean,
  unavailable: Schema.optionalKey(Schema.Literal(true)),
  branchVerified: Schema.Boolean,
  matches: Schema.NullOr(Schema.Boolean),
  online: Schema.Boolean,
  scannedAt: Schema.DateTimeUtc,
  lastSession: Schema.optionalKey(FolderSession),
});
export type PullRequestCopy = typeof PullRequestCopy.Type;

export const PullRequestStatus = Schema.Literals([
  "draft",
  "conflicts",
  "changes-requested",
  "your-review",
  "awaiting-review",
  "behind",
  "blocked",
  "ready",
  "approved",
  "open",
  "unknown",
]);
export type PullRequestStatus = typeof PullRequestStatus.Type;

export const PullRequestReviewers = Schema.Struct({
  approved: Schema.Array(Schema.String),
  changesRequested: Schema.Array(Schema.String),
  awaitingReview: Schema.Array(Schema.String),
  partial: Schema.Boolean,
});
export type PullRequestReviewers = typeof PullRequestReviewers.Type;

export const PullRequestActions = Schema.Literals([
  "passed",
  "failed",
  "running",
  "partial",
  "none",
  "skipped",
  "needs-access",
  "unavailable",
]);

export const PullRequestRow = Schema.Struct({
  ...PullRequest.fields,
  repository: RepositoryKey,
  label: Schema.String,
  author: Schema.NullOr(Schema.String),
  section: Schema.Literals(["review", "opened", "other"]),
  checks: Schema.NullOr(Schema.String),
  actions: Schema.optionalKey(PullRequestActions),
  reviewers: Schema.NullOr(PullRequestReviewers),
  comments: Schema.NullOr(Count),
  status: PullRequestStatus,
  reviewDecision: Schema.NullOr(Schema.String),
  mergeStateStatus: Schema.NullOr(Schema.String),
  additions: Schema.NullOr(Count),
  deletions: Schema.NullOr(Count),
  createdAt: Schema.NullOr(Schema.DateTimeUtc),
  updatedAt: Schema.NullOr(Schema.DateTimeUtc),
  readAt: Schema.DateTimeUtc,
  stale: Schema.Boolean,
  copies: Schema.Array(PullRequestCopy),
});
export type PullRequestRow = typeof PullRequestRow.Type;

export const PullRequestPage = Schema.Struct({
  rows: Schema.Array(PullRequestRow),
  transferred: Schema.optionalKey(Schema.Array(GithubPath)),
  total: Count,
  personal: Count,
  identified: Schema.Boolean,
  latestReadAt: Schema.NullOr(Schema.DateTimeUtc),
  connected: Schema.Boolean,
  limited: Schema.Boolean,
  retryAt: Schema.optionalKey(Schema.DateTimeUtc),
  oldestStaleAt: Schema.optionalKey(Schema.DateTimeUtc),
  pending: Schema.optionalKey(Count),
  unavailable: Count,
  partial: Count,
  stale: Count,
  failed: Schema.Boolean,
});
export type PullRequestPage = typeof PullRequestPage.Type;
