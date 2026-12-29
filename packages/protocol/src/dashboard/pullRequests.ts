import { Schema } from "effect";

import { PullRequest } from "../domain/checkout.ts";
import { Count } from "../domain/count.ts";
import { MachineId } from "../domain/machine.ts";
import { RepositoryKey } from "../domain/repositoryIdentity.ts";
import { LocalWorkQuery } from "./localWork.ts";

export const PullRequestQuery = Schema.Struct({
  ...LocalWorkQuery.fields,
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
});
export type PullRequestCopy = typeof PullRequestCopy.Type;

export const PullRequestRow = Schema.Struct({
  ...PullRequest.fields,
  repository: RepositoryKey,
  label: Schema.String,
  author: Schema.NullOr(Schema.String),
  section: Schema.Literals(["review", "opened", "other"]),
  checks: Schema.NullOr(Schema.String),
  readAt: Schema.DateTimeUtc,
  stale: Schema.Boolean,
  copies: Schema.Array(PullRequestCopy),
});
export type PullRequestRow = typeof PullRequestRow.Type;

export const PullRequestPage = Schema.Struct({
  rows: Schema.Array(PullRequestRow),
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
