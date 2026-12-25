import { Schema } from "effect";

import { PullRequest } from "./checkout.ts";
import { Count } from "./count.ts";
import { ReportedList } from "./reported.ts";
import { RepositoryKey } from "./repositoryIdentity.ts";

export const GithubToken = Schema.Trim.check(
  Schema.isPattern(/^github_pat_\w+$/, { expected: "a fine-grained GitHub token" }),
);

export const GithubOwner = Schema.String.pipe(Schema.brand("GithubOwner"));
export type GithubOwner = typeof GithubOwner.Type;

export const PullRequestReading = Schema.Struct({
  key: RepositoryKey,
  pullRequests: ReportedList(PullRequest),
  onlyOwn: Schema.Boolean,
  readAt: Schema.DateTimeUtc,
});
export type PullRequestReading = typeof PullRequestReading.Type;

export const IgnoredGithubOwnerChange = Schema.Struct({
  owner: GithubOwner,
  ignored: Schema.Boolean,
});
export type IgnoredGithubOwnerChange = typeof IgnoredGithubOwnerChange.Type;

export const GithubTokenExpiry = Schema.Struct({
  owner: GithubOwner,
  expiresAt: Schema.DateTimeUtc,
});
export type GithubTokenExpiry = typeof GithubTokenExpiry.Type;

export const GithubOwnerStatus = Schema.Struct({
  owner: GithubOwner,
  token: Schema.NullOr(
    Schema.Struct({
      login: Schema.String,
      rejected: Schema.Boolean,
      expiresAt: Schema.NullOr(Schema.DateTimeUtc),
    }),
  ),
  read: Count,
  unreadable: Schema.Array(Schema.String),
});
export type GithubOwnerStatus = typeof GithubOwnerStatus.Type;

export const GithubStatus = Schema.Struct({
  owners: Schema.Array(GithubOwnerStatus),
  checkedAt: Schema.NullOr(Schema.DateTimeUtc),
  failure: Schema.NullOr(Schema.String),
  ignored: Schema.Array(GithubOwner),
});
export type GithubStatus = typeof GithubStatus.Type;
