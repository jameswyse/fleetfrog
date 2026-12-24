import { DateTime } from "effect";

import type { Checkout, GithubState } from "@fleetfrog/protocol/domain/checkout";
import type { Repository } from "@fleetfrog/protocol/domain/fleet";
import type { PullRequestReading } from "@fleetfrog/protocol/domain/github";

const isNewer = (byMachine: GithubState, byHub: PullRequestReading | undefined) =>
  byHub === undefined || DateTime.isGreaterThan(byMachine.checkedAt, byHub.readAt);

const mergedNumbers = (byMachines: ReadonlyArray<GithubState>) =>
  new Set(
    byMachines.flatMap(({ mergedPullRequests }) => mergedPullRequests.map(({ number }) => number)),
  );

export function githubSummary({ github: byHub, checkouts }: Repository) {
  const byMachines = checkouts
    .flatMap(({ checkout }) => (checkout.github === null ? [] : [checkout.github]))
    .toSorted((left, right) => DateTime.Order(left.checkedAt, right.checkedAt));

  const latest = byMachines.at(-1);
  const newer = byMachines.filter((byMachine) => isNewer(byMachine, byHub));
  const older = byHub?.onlyOwn ? byMachines.slice(0, byMachines.length - newer.length) : [];

  const merged = mergedNumbers(byMachines);

  const open = new Map(
    [...older, ...(byHub === undefined ? [] : [byHub]), ...newer].flatMap(({ pullRequests }) =>
      pullRequests.map((pull) => [pull.number, pull] as const),
    ),
  );

  return {
    defaultBranch: latest?.defaultBranch ?? null,
    checkedAt: byHub?.readAt ?? latest?.checkedAt ?? null,
    pullRequests: [...open.values()]
      .filter(({ number }) => !merged.has(number))
      .toSorted((left, right) => right.number - left.number),
  };
}

export function pullRequestFor(
  byHub: PullRequestReading | undefined,
  { github }: Pick<Checkout, "github">,
  branch: string,
) {
  const byMachine = github?.pullRequests.find((pull) => pull.branch === branch);

  if (github === null || byMachine === undefined) {
    const merged = mergedNumbers(github === null ? [] : [github]);

    return (
      byHub?.pullRequests.find((pull) => pull.branch === branch && !merged.has(pull.number)) ?? null
    );
  }

  if (isNewer(github, byHub)) {
    return byMachine;
  }

  return (
    byHub?.pullRequests.find(({ number }) => number === byMachine.number) ??
    (byHub?.onlyOwn ? byMachine : null)
  );
}
