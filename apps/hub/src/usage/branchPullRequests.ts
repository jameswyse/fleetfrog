import { BranchKey, branchOf } from "@fleetfrog/protocol/domain/branchKey";
import { mergedPullNumbers, pullRequestGroups } from "@fleetfrog/protocol/domain/github";

import { personalPullRequests, type Readings } from "../github/githubReadings.ts";

import type { PullRequest } from "@fleetfrog/protocol/domain/checkout";
import type { Fleet } from "@fleetfrog/protocol/domain/fleet";
import type { UsageReport } from "@fleetfrog/protocol/domain/usage";

function pullRequestIndex(
  readable: Fleet["repositories"],
  readings: Readings,
  account: string | undefined,
) {
  const groups = pullRequestGroups(
    readable.filter(
      ({ key, checkouts }) =>
        !readings.repositories.get(key)?.transferred &&
        !checkouts.some(({ checkout }) => checkout.githubTransferred),
    ),
    { readings: readings.repositories },
  );

  const repositories = Map.groupBy(readable, ({ key }) => key);
  const upstream = new Map<string, PullRequest | null>();

  for (const group of groups.values()) {
    const { hub, checkouts, matches, repos } = group;

    for (const { key } of repos) {
      repositories.set(key, repos);
    }

    if (!hub) {
      continue;
    }

    const details = readings.repositories.get(hub.key)?.details;

    if (!details) {
      continue;
    }

    const merged = mergedPullNumbers(
      checkouts.flatMap(({ checkout }) => checkout.github ?? []),
      matches,
    );

    for (const pull of [...hub.pullRequests, ...personalPullRequests(details, account)]) {
      const head = details.byNumber.get(pull.number);

      if (!head?.path || group.aliases.has(head.path) || merged.has(pull.number)) {
        continue;
      }

      const fork = groups.get(head.path);

      if (!fork) {
        continue;
      }

      for (const key of new Set(fork.repos.map((repo) => repo.key))) {
        const branch = `${key}:${head.branch}`;
        upstream.set(branch, upstream.has(branch) ? null : pull);
      }
    }
  }

  return { repositories, upstream };
}

export function withPullRequests(
  report: UsageReport,
  readable: Fleet["repositories"],
  readings: Readings,
  account?: string,
): UsageReport {
  const { repositories, upstream } = pullRequestIndex(readable, readings, account);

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
          ...(github?.onlyOwn
            ? personalPullRequests(readings.repositories.get(github.key)?.details, account)
            : []),
          ...checkouts.flatMap(({ checkout }) =>
            checkout.github === null
              ? []
              : [...checkout.github.pullRequests, ...checkout.github.mergedPullRequests],
          ),
        ])
        .filter((pull) => pull.branch === branch)
        .toSorted((left, right) => right.number - left.number);

      const latest = known[0] ?? upstream.get(group.id);

      return !latest
        ? group
        : { ...group, pullRequest: { number: latest.number, url: latest.url } };
    }),
  };
}
