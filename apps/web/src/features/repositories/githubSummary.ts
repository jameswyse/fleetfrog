import {
  openPullRequests,
  pullRequestGroups,
  newerThanHub,
  mergedPullNumbers,
} from "@fleetfrog/protocol/domain/github";

import type { Checkout } from "@fleetfrog/protocol/domain/checkout";
import type { Repository } from "@fleetfrog/protocol/domain/fleet";
import type { PullRequestReading } from "@fleetfrog/protocol/domain/github";

export function githubSummary({ github, checkouts }: Repository) {
  const summary = openPullRequests(github, checkouts);

  return { ...summary, pullRequests: summary.pullRequests.map(({ pull }) => pull) };
}

export function fleetPullRequests(repositories: ReadonlyArray<Repository>) {
  const groups = pullRequestGroups(repositories);

  return [...groups].flatMap(([path, { repos, hub, checkouts, matches }]) => {
    const repository = repos.find((repo) => repo.key === hub?.key) ?? repos[0];

    if (!repository) {
      return [];
    }

    return openPullRequests(hub, checkouts, matches).pullRequests.map(({ pull }) => ({
      repository,
      pull: { ...pull, url: `https://github.com/${path}/pull/${pull.number}` },
    }));
  });
}

export function pullRequestFor(
  byHub: PullRequestReading | undefined,
  { github }: Pick<Checkout, "github">,
  branch: string,
) {
  const byMachine = github?.pullRequests.find((pull) => pull.branch === branch);

  if (github === null || byMachine === undefined) {
    const merged = mergedPullNumbers(github === null ? [] : [github]);

    return (
      byHub?.pullRequests.find((pull) => pull.branch === branch && !merged.has(pull.number)) ?? null
    );
  }

  if (newerThanHub(github, byHub)) {
    return byMachine;
  }

  return (
    byHub?.pullRequests.find(({ number }) => number === byMachine.number) ??
    (byHub?.onlyOwn ? byMachine : null)
  );
}
