import { BranchKey, branchOf } from "@fleetfrog/protocol/domain/branchKey";

import type { Fleet } from "@fleetfrog/protocol/domain/fleet";
import type { UsageReport } from "@fleetfrog/protocol/domain/usage";

export function withPullRequests(report: UsageReport, fleet: Fleet): UsageReport {
  const repositories = Map.groupBy([...fleet.repositories, ...fleet.archive], ({ key }) => key);

  return {
    ...report,
    groups: report.groups.map((group) => {
      if (group.id === null) {
        return group;
      }

      const { repository, branch } = branchOf(BranchKey.make(group.id));

      const known = (repository === null ? [] : (repositories.get(repository) ?? []))
        .flatMap(({ github, checkouts }) => [
          ...(github?.pullRequests ?? []),
          ...checkouts.flatMap(({ checkout }) =>
            checkout.github === null
              ? []
              : [...checkout.github.pullRequests, ...checkout.github.mergedPullRequests],
          ),
        ])
        .filter((pull) => pull.branch === branch)
        .toSorted((left, right) => right.number - left.number);

      const [latest] = known;

      return latest === undefined
        ? group
        : { ...group, pullRequest: { number: latest.number, url: latest.url } };
    }),
  };
}
