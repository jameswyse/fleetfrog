import {
  Context,
  DateTime,
  Duration,
  Effect,
  Layer,
  Result,
  Stream,
  SubscriptionRef,
} from "effect";

import { rateLimited } from "../connections/connectionFailure.ts";
import { followConnection } from "../connections/followConnection.ts";
import {
  readJobs,
  readRepositories,
  readRuns,
  type Jobs,
  type JobRepository,
  type Page,
  type Runs,
} from "./githubJobsApi.ts";
import { GithubReadings } from "./githubReadings.ts";
import { GithubStore, type GithubConnection, type GithubSettings } from "./githubStore.ts";
import { runningJob } from "./runningJob.ts";
import { selectRepositories } from "./selectRepositories.ts";

import type { RunnerPrices, RunningJob } from "@fleetfrog/protocol/domain/runnerPrices";

import type { ConnectionFailure } from "../connections/connectionFailure.ts";
import type { DashboardPresence } from "../dashboard/dashboardPresence.ts";

interface RunJobs {
  readonly readAt: DateTime.Utc;
  readonly pages: ReadonlyArray<Page<Jobs>>;
}

interface Checked {
  readonly repo: JobRepository;
  readonly runs: Page<Runs>;
  readonly jobs: ReadonlyMap<number, RunJobs>;
  readonly nextRun: number;
}

interface OwnerJobs {
  readonly checked: ReadonlyMap<string, Checked>;
  readonly pass: number;
  readonly remaining: ReadonlyArray<JobRepository>;
  readonly cursor: string | null;
}

interface State {
  readonly settings: GithubSettings | null;
  readonly owners: ReadonlyMap<string, OwnerJobs>;
  readonly next: number;
  readonly failure: ConnectionFailure | null;
}

const empty: State = { settings: null, owners: new Map(), next: 0, failure: null };

export class GithubJobs extends Context.Service<
  GithubJobs,
  SubscriptionRef.SubscriptionRef<State>
>()("fleetfrog/GithubJobs") {
  static readonly layer = Layer.effect(this)(SubscriptionRef.make(empty));
}

export const visibleJobReadings = (
  jobs: GithubJobs["Service"],
  watchers: DashboardPresence["Service"]["watchers"],
) =>
  Stream.zipLatestWith(
    SubscriptionRef.changes(jobs),
    SubscriptionRef.changes(watchers).pipe(
      Stream.map((count) => count > 0),
      Stream.changes,
    ),
    (state, visible) => (visible ? state : empty),
  );

export const runningJobs = Effect.fnUntraced(function* (
  settings: GithubSettings | null,
  latest: State,
  prices: RunnerPrices,
) {
  const jobs: Array<RunningJob & { readonly runnerName: string | null }> = [];

  if (!settings || settings !== latest.settings || latest.failure?.reason === "RateLimited") {
    return jobs;
  }

  const now = yield* DateTime.now;
  const oldest = DateTime.subtract(now, { minutes: Math.max(5, settings.connections.length * 2) });

  for (const [owner, state] of latest.owners) {
    for (const { repo, runs, jobs: pages } of state.checked.values()) {
      for (const run of runs.value.workflow_runs) {
        const reading = pages.get(run.id);

        if (!reading || DateTime.isLessThan(reading.readAt, oldest)) {
          continue;
        }

        const listed = reading.pages.flatMap(({ value }) => value.jobs);

        for (const job of listed) {
          const running = runningJob(owner, repo.name, run, job, prices);

          if (running !== null) {
            jobs.push(running);
          }
        }
      }
    }
  }

  return jobs;
});

const pause = rateLimited("GitHub", Duration.minutes(5));

const readJobPages = Effect.fn("GithubJobs.readJobPages")(function* (
  token: string,
  path: string,
  run: number,
  saved: ReadonlyArray<Page<Jobs>>,
) {
  const pages = [];

  for (let index = 0; index < 3; index++) {
    const { page, nearLimit } = yield* readJobs(token, path, run, index + 1, saved[index]);

    if (nearLimit) {
      return yield* pause;
    }

    if (!page) {
      break;
    }

    pages.push(page);

    if (page.value.total_count <= pages.length * 100) {
      break;
    }
  }

  return pages;
});

const pollOwner = Effect.fn("GithubJobs.pollOwner")(function* (
  { owner, token }: GithubConnection,
  previous: OwnerJobs | undefined,
) {
  const first = yield* readRepositories(token, owner, null);

  if (first.nearLimit) {
    return yield* pause;
  }

  const newest = first.answered.repositoryOwner?.repositories;

  if (!newest) {
    return undefined;
  }

  let remaining = previous?.remaining ?? [];
  let cursor = previous?.cursor ?? null;

  if (remaining.length === 0) {
    const next = cursor === null ? first : yield* readRepositories(token, owner, cursor);

    if (next.nearLimit) {
      return yield* pause;
    }

    const page = next.answered.repositoryOwner?.repositories;
    remaining = page?.nodes ?? [];
    cursor = page?.pageInfo.hasNextPage ? page.pageInfo.endCursor : null;
  }

  const checked = new Map(previous?.checked);

  const running = [...checked.values()].flatMap(({ runs, repo }) =>
    runs.value.workflow_runs.length ? [repo] : [],
  );

  const pass = previous?.pass ?? 0;
  const choice = selectRepositories(newest.nodes, running, remaining, pass, yield* DateTime.now);

  for (const [name, { runs }] of checked) {
    if (!runs.value.workflow_runs.length && !choice.selected.some((repo) => repo.name === name)) {
      checked.delete(name);
    }
  }

  for (const repo of choice.selected) {
    const path = `${encodeURIComponent(owner)}/${encodeURIComponent(repo.name)}`;
    const before = checked.get(repo.name);
    const runs = yield* readRuns(token, path, before?.runs);

    if (runs.nearLimit) {
      return yield* pause;
    }

    if (!runs.page) {
      checked.delete(repo.name);
      continue;
    }

    const active = runs.page.value.workflow_runs;
    const start = active.length > 2 ? (before?.nextRun ?? 0) % active.length : 0;
    const selected = [...active.slice(start), ...active.slice(0, start)].slice(0, 2);
    const jobs = new Map<number, RunJobs>();

    for (const run of active) {
      const saved = before?.jobs.get(run.id);

      if (!selected.includes(run)) {
        if (saved) {
          jobs.set(run.id, saved);
        }

        continue;
      }

      const pages = yield* readJobPages(token, path, run.id, saved?.pages ?? []);
      jobs.set(run.id, { pages, readAt: yield* DateTime.now });
    }

    checked.set(repo.name, { repo, runs: runs.page, jobs, nextRun: start + selected.length });
  }

  return { checked, pass: pass + 1, remaining: choice.remaining, cursor };
});

export const keepReadingGithubJobs = Effect.gen(function* () {
  const store = yield* GithubStore;
  const readings = yield* GithubJobs;
  const github = yield* GithubReadings;
  const interval = Effect.succeed(Duration.minutes(1));

  return yield* followConnection({
    connection: store.connection,
    readings,
    readingsFrom: () => empty,
    read: Effect.fnUntraced(function* (settings: GithubSettings) {
      const limits = yield* SubscriptionRef.get(github);
      const { owners, next } = yield* SubscriptionRef.get(readings);
      const account = settings.connections[next];

      if (!account || limits.nearLimit || limits.failure?.reason === "RateLimited") {
        yield* SubscriptionRef.set(readings, empty);

        return;
      }

      const result = yield* Effect.result(pollOwner(account, owners.get(account.owner)));
      const updated = new Map(owners);

      if (Result.isSuccess(result) && result.success) {
        updated.set(account.owner, result.success);
      } else {
        updated.delete(account.owner);
      }

      yield* SubscriptionRef.set(readings, {
        settings,
        owners: updated,
        next: (next + 1) % settings.connections.length,
        failure: Result.isFailure(result) ? result.failure : null,
      });
    }),
    interval,
    freshFor: interval,
    task: "Reading GitHub Actions jobs",
  });
});
