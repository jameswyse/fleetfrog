import { DateTime } from "effect";

import type { Checkout } from "@fleetfrog/protocol/domain/checkout";
import type { Repository } from "@fleetfrog/protocol/domain/fleet";
import type { PullRequestReading } from "@fleetfrog/protocol/domain/github";

function addsTo(byHub: PullRequestReading | undefined, checkedAt: DateTime.Utc) {
  return byHub === undefined || byHub.onlyOwn || DateTime.isGreaterThan(checkedAt, byHub.readAt);
}

export function githubSummary({ github: byHub, checkouts }: Repository) {
  const byMachines = checkouts
    .flatMap(({ checkout }) => (checkout.github === null ? [] : [checkout.github]))
    .toSorted((left, right) => DateTime.Order(left.checkedAt, right.checkedAt));

  const latest = byMachines.at(-1);

  const open = new Map(
    [byHub, ...byMachines.filter(({ checkedAt }) => addsTo(byHub, checkedAt))].flatMap((source) =>
      (source?.pullRequests ?? []).map((pull) => [pull.number, pull] as const),
    ),
  );

  return {
    defaultBranch: latest?.defaultBranch ?? null,
    checkedAt: byHub?.readAt ?? latest?.checkedAt ?? null,
    pullRequests: [...open.values()].toSorted((left, right) => right.number - left.number),
  };
}

export function pullRequestFor(
  byHub: PullRequestReading | undefined,
  { github }: Pick<Checkout, "github">,
  branch: string,
) {
  const byMachine = github?.pullRequests.find((pull) => pull.branch === branch);

  if (byMachine !== undefined && github !== null && addsTo(byHub, github.checkedAt)) {
    return byMachine;
  }

  return (
    byHub?.pullRequests.find(({ number }) => number === byMachine?.number) ??
    byHub?.pullRequests.find((pull) => pull.branch === branch) ??
    null
  );
}
