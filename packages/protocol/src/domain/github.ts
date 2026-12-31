import { DateTime, Schema } from "effect";

import { PullRequest } from "./checkout.ts";
import { Count } from "./count.ts";
import { ReportedList } from "./reported.ts";
import { RepositoryKey, repositoryKey } from "./repositoryIdentity.ts";

import type { GithubState } from "./checkout.ts";
import type { Repository } from "./fleet.ts";

export const GithubToken = Schema.Trim.check(
  Schema.isPattern(/^github_pat_\w+$/, { expected: "a fine-grained GitHub token" }),
);

const GithubUsername = Schema.String.check(
  Schema.isPattern(/^(?!(?:github_pat|gh[pousr])_)[a-z0-9][a-z0-9_-]{0,38}$/iu),
);

export function githubUsernameProblem(login: string) {
  if (!login) {
    return "Enter your GitHub username.";
  }

  return Schema.is(GithubUsername)(login)
    ? null
    : "Check the username. Use up to 39 letters, numbers, hyphens or underscores.";
}

export const GithubOwner = Schema.String.pipe(Schema.brand("GithubOwner"));
export type GithubOwner = typeof GithubOwner.Type;

export const GithubPath = Schema.String.check(
  Schema.isPattern(/^[a-zA-Z0-9_-]+\/(?!\.{1,2}$)[a-zA-Z0-9_.-]+$/u),
);

export const GithubClonePath = GithubPath.check(
  Schema.makeFilter((path) => !path.toLowerCase().endsWith(".git") || "Leave off the .git suffix."),
);

export function githubClone(path: string) {
  const identity = { _tag: "Remote", host: "github.com", path: path.toLowerCase() } as const;

  const repository: Repository = {
    identity,
    key: repositoryKey(identity),
    name: path.slice(path.indexOf("/") + 1),
    label: path,
    checkouts: [],
  };

  return { repository, path, url: `https://github.com/${path}.git` };
}

export const PullRequestReading = Schema.Struct({
  key: RepositoryKey,
  repositoryId: Schema.optionalKey(Schema.String),
  renamedTo: Schema.optionalKey(GithubPath),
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

export const GithubOwnerStatus = Schema.Struct({
  owner: GithubOwner,
  token: Schema.NullOr(
    Schema.Struct({
      login: Schema.String,
      rejected: Schema.Boolean,
      needsActions: Schema.optionalKey(Schema.Literal(true)),
      expiresAt: Schema.NullOr(Schema.DateTimeUtc),
    }),
  ),
  read: Count,
  unreadable: Schema.Array(Schema.String),
});
export type GithubOwnerStatus = typeof GithubOwnerStatus.Type;

export const GithubStatus = Schema.Struct({
  moves: Schema.Array(Schema.Struct({ path: Schema.String, renamedTo: Schema.NullOr(GithubPath) })),
  owners: Schema.Array(GithubOwnerStatus),
  checkedAt: Schema.NullOr(Schema.DateTimeUtc),
  failure: Schema.NullOr(Schema.String),
  ignored: Schema.Array(GithubOwner),
});
export type GithubStatus = typeof GithubStatus.Type;

export const newerThanHub = (byMachine: GithubState, byHub: PullRequestReading | undefined) =>
  byHub === undefined || DateTime.isGreaterThan(byMachine.checkedAt, byHub.readAt);

export type PullMatches = (pull: Pick<PullRequest, "url" | "number">) => boolean;

const isGithubPath = Schema.is(GithubPath);

export function githubPullPath({ url, number }: Pick<PullRequest, "url" | "number">) {
  const prefix = "https://github.com/";
  const suffix = `/pull/${number}`;
  const address = url.toLowerCase();

  if (!address.startsWith(prefix) || !address.endsWith(suffix)) {
    return undefined;
  }

  const path = address.slice(prefix.length, -suffix.length);

  return isGithubPath(path) ? path : undefined;
}

function machinePullPath({ checkouts }: Repository, path: string, useUnmatched: boolean) {
  const owner = path.split("/")[0];

  const readings = checkouts
    .flatMap(({ checkout }) => checkout.github ?? [])
    .toSorted((a, b) => DateTime.Order(b.checkedAt, a.checkedAt));

  for (const { pullRequests, mergedPullRequests, unmatchedPullRequests } of readings) {
    const unmatched = useUnmatched ? (unmatchedPullRequests ?? []) : [];

    for (const pull of [...pullRequests, ...mergedPullRequests, ...unmatched]) {
      const address = githubPullPath(pull);

      if (address && address.split("/")[0] === owner) {
        return address;
      }
    }
  }

  return path;
}

export function pullRequestGroups(
  repositories: ReadonlyArray<Repository>,
  {
    readings,
    useUnmatched = false,
  }: {
    readonly readings?: ReadonlyMap<
      RepositoryKey,
      { readonly pullRequests: PullRequestReading | null; readonly renamedTo?: string }
    >;
    readonly useUnmatched?: boolean;
  } = {},
) {
  const sources = repositories.flatMap((repo) => {
    if (repo.identity._tag !== "Remote" || repo.identity.host !== "github.com") {
      return [];
    }

    const reading = readings?.get(repo.key);
    const hub = readings ? (reading?.pullRequests ?? undefined) : repo.github;
    const path = repo.identity.path.toLowerCase();

    const confirmed = reading?.renamedTo ?? hub?.renamedTo;

    const canonical =
      confirmed?.toLowerCase() ?? (hub ? path : machinePullPath(repo, path, useUnmatched));

    return [{ repo, path, hub, canonical }];
  });

  const groups = Map.groupBy(sources, (source) => source.canonical);

  return new Map(
    [...groups].map(([path, members]) => {
      const aliases = new Set([path, ...members.map((member) => member.path)]);

      const matches: PullMatches = (pull) => {
        const address = githubPullPath(pull);

        return address !== undefined && aliases.has(address);
      };

      const latest = members.toSorted(
        (a, b) => (b.hub?.readAt.epochMilliseconds ?? -1) - (a.hub?.readAt.epochMilliseconds ?? -1),
      )[0];

      const repos = members.map((member) => member.repo);

      return [
        path,
        {
          repos,
          hub: latest?.hub,
          checkouts: repos.flatMap((repo) => repo.checkouts),
          matches,
          aliases,
        },
      ] as const;
    }),
  );
}

export const mergedPullNumbers = (
  byMachines: ReadonlyArray<GithubState>,
  matches: PullMatches = () => true,
) =>
  new Set(
    byMachines.flatMap(({ mergedPullRequests }) =>
      mergedPullRequests.filter(matches).map(({ number }) => number),
    ),
  );

export function githubReadingsByTime(checkouts: Repository["checkouts"]) {
  return checkouts
    .flatMap(({ checkout }) => (checkout.github === null ? [] : [checkout.github]))
    .toSorted((left, right) => DateTime.Order(left.checkedAt, right.checkedAt));
}

export function openPullRequests(
  byHub: PullRequestReading | undefined,
  checkouts: Repository["checkouts"],
  matches: PullMatches = () => true,
  unmatchedFor?: string | null,
) {
  const byMachines = githubReadingsByTime(checkouts);
  const latest = byMachines.at(-1);
  const newer = byMachines.filter((byMachine) => newerThanHub(byMachine, byHub));
  const older = byHub?.onlyOwn ? byMachines.slice(0, byMachines.length - newer.length) : [];

  const merged = mergedPullNumbers(byMachines, matches);

  const open = new Map(
    [...older, ...(byHub === undefined ? [] : [byHub]), ...newer].flatMap((reading) =>
      (reading === byHub ? reading.pullRequests : reading.pullRequests.filter(matches)).map(
        (pull) =>
          [
            pull.number,
            { pull, readAt: "readAt" in reading ? reading.readAt : reading.checkedAt },
          ] as const,
      ),
    ),
  );

  if (unmatchedFor !== undefined) {
    const reports = checkouts
      .flatMap(({ machineId, checkout }) =>
        !checkout.unavailable && checkout.github?.unmatchedPullRequests !== undefined
          ? [
              {
                machineId,
                at: checkout.github.checkedAt,
                pulls: checkout.github.unmatchedPullRequests,
              },
            ]
          : [],
      )
      .toSorted((left, right) => DateTime.Order(right.at, left.at));

    const selected = reports.find(
      ({ machineId }) => unmatchedFor === null || unmatchedFor === machineId,
    );

    if (selected) {
      for (const pull of selected.pulls) {
        if (!open.has(pull.number) && matches(pull)) {
          open.set(pull.number, { pull, readAt: selected.at });
        }
      }
    }

    for (const { at, pulls } of reports) {
      for (const pull of pulls) {
        const prior = open.get(pull.number);

        if (prior && DateTime.isGreaterThan(at, prior.readAt) && matches(pull)) {
          open.set(pull.number, {
            pull: { ...prior.pull, title: pull.title, draft: pull.draft },
            readAt: at,
          });
        }
      }
    }
  }

  return {
    defaultBranch: latest?.defaultBranch ?? null,
    checkedAt: byHub?.readAt ?? latest?.checkedAt ?? null,
    pullRequests: [...open.values()]
      .filter(({ pull }) => !merged.has(pull.number))
      .toSorted((left, right) => right.pull.number - left.pull.number),
  };
}
