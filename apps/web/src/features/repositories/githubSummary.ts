import {
  githubPullPath,
  openPullRequests,
  pullRequestGroups,
  newerThanHub,
  mergedPullNumbers,
} from "@fleetfrog/protocol/domain/github";

import type { Checkout } from "@fleetfrog/protocol/domain/checkout";
import type { Repository } from "@fleetfrog/protocol/domain/fleet";
import type { PullMatches, PullRequestReading } from "@fleetfrog/protocol/domain/github";

export function githubSummary({ github, checkouts }: Repository) {
  const summary = openPullRequests(github, checkouts);

  return { ...summary, pullRequests: summary.pullRequests.map(({ pull }) => pull) };
}

export function fleetPullRequests(repositories: ReadonlyArray<Repository>) {
  const groups = pullRequestGroups(repositories);

  const seen = new Set<string>();

  for (const [path, { checkouts }] of groups) {
    const owner = path.split("/")[0];

    for (const { checkout } of checkouts) {
      for (const merge of checkout.github?.mergedPullRequests ?? []) {
        if (githubPullPath(merge)?.split("/")[0] === owner) {
          seen.add(merge.url.toLowerCase());
        }
      }
    }
  }

  return [...groups].flatMap(([path, { repos, hub, checkouts, matches }]) => {
    const repository = repos.find((repo) => repo.key === hub?.key) ?? repos[0];

    if (!repository) {
      return [];
    }

    const accept: PullMatches = hub
      ? matches
      : (pull) => githubPullPath(pull)?.split("/")[0] === path.split("/")[0];

    return openPullRequests(hub, checkouts, accept).pullRequests.flatMap(({ pull }) => {
      const url = hub ? `https://github.com/${path}/pull/${pull.number}` : pull.url.toLowerCase();

      if (seen.has(url)) {
        return [];
      }

      seen.add(url);

      return [{ repository, pull: { ...pull, url } }];
    });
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
