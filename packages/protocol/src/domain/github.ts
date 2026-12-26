import { DateTime, Schema } from "effect";

import { PullRequest } from "./checkout.ts";
import { Count } from "./count.ts";
import { ReportedList } from "./reported.ts";
import { RepositoryKey } from "./repositoryIdentity.ts";

import type { GithubState } from "./checkout.ts";
import type { Repository } from "./fleet.ts";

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

export const newerThanHub = (byMachine: GithubState, byHub: PullRequestReading | undefined) =>
  byHub === undefined || DateTime.isGreaterThan(byMachine.checkedAt, byHub.readAt);

export const mergedPullNumbers = (byMachines: ReadonlyArray<GithubState>) =>
  new Set(
    byMachines.flatMap(({ mergedPullRequests }) => mergedPullRequests.map(({ number }) => number)),
  );

export function openPullRequests(
  byHub: PullRequestReading | undefined,
  checkouts: Repository["checkouts"],
) {
  const byMachines = checkouts
    .flatMap(({ checkout }) => (checkout.github === null ? [] : [checkout.github]))
    .toSorted((left, right) => DateTime.Order(left.checkedAt, right.checkedAt));

  const latest = byMachines.at(-1);
  const newer = byMachines.filter((byMachine) => newerThanHub(byMachine, byHub));
  const older = byHub?.onlyOwn ? byMachines.slice(0, byMachines.length - newer.length) : [];

  const merged = mergedPullNumbers(byMachines);

  const open = new Map(
    [...older, ...(byHub === undefined ? [] : [byHub]), ...newer].flatMap((reading) =>
      reading.pullRequests.map(
        (pull) =>
          [
            pull.number,
            { pull, readAt: "readAt" in reading ? reading.readAt : reading.checkedAt },
          ] as const,
      ),
    ),
  );

  return {
    defaultBranch: latest?.defaultBranch ?? null,
    checkedAt: byHub?.readAt ?? latest?.checkedAt ?? null,
    pullRequests: [...open.values()]
      .filter(({ pull }) => !merged.has(pull.number))
      .toSorted((left, right) => right.pull.number - left.pull.number),
  };
}
