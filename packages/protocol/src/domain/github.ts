import { Schema } from "effect";

import { PullRequest } from "./checkout.ts";
import { Count } from "./count.ts";
import { ReportedList } from "./reported.ts";
import { RepositoryKey } from "./repositoryIdentity.ts";

export const GithubToken = Schema.Trim.check(
  Schema.isPattern(/^github_pat_\w+$/, { expected: "a fine-grained GitHub token" }),
);

export const PullRequestReading = Schema.Struct({
  key: RepositoryKey,
  pullRequests: ReportedList(PullRequest),
  onlyOwn: Schema.Boolean,
  readAt: Schema.DateTimeUtc,
});
export type PullRequestReading = typeof PullRequestReading.Type;

export const GithubStatus = Schema.Struct({
  login: Schema.String,
  checkedAt: Schema.NullOr(Schema.DateTimeUtc),
  failure: Schema.NullOr(Schema.String),
  unreadable: Schema.Array(Schema.String),
  onlyOwn: Count,
});
export type GithubStatus = typeof GithubStatus.Type;
