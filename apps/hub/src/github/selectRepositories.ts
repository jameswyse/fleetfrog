import type { DateTime } from "effect";

import type { JobRepository } from "./githubJobsApi.ts";

const recentFor = 3_600_000;
const recentPerPass = 4;

export function selectRepositories(
  newest: ReadonlyArray<JobRepository>,
  running: ReadonlyArray<JobRepository>,
  quiet: ReadonlyArray<JobRepository>,
  pass: number,
  now: DateTime.Utc,
) {
  const recent = newest.filter(
    ({ pushedAt }) =>
      pushedAt !== null && now.epochMilliseconds - pushedAt.epochMilliseconds < recentFor,
  );

  const active = new Map([...running, ...recent].map((repo) => [repo.name, repo]));
  const candidates = [...active.values()];
  const start = candidates.length > recentPerPass ? (pass * recentPerPass) % candidates.length : 0;

  const selected = [...candidates.slice(start), ...candidates.slice(0, start)].slice(
    0,
    recentPerPass,
  );

  const other = quiet.findIndex(({ name }) => !active.has(name));

  return {
    selected: other < 0 ? selected : [...selected, ...quiet.slice(other, other + 1)],
    remaining: other < 0 ? [] : quiet.slice(other + 1),
  };
}
