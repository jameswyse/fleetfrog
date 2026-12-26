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
  readonly deniedUntil: ReadonlyMap<string, DateTime.Utc>;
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

    if (!page) {
      return { denied: true, nearLimit } as const;
    }

    if (nearLimit) {
      return yield* pause;
    }

    pages.push(page);

    if (page.value.total_count <= pages.length * 100) {
      break;
    }
  }

  return { pages, readAt: yield* DateTime.now };
});

const isUnavailable = (failure: ConnectionFailure) => failure.reason === "Unavailable";

const pollRepository = Effect.fn("GithubJobs.pollRepository")(function* (
  { token, owner }: GithubConnection,
  repo: JobRepository,
  before: Checked | undefined,
) {
  const path = `${encodeURIComponent(owner)}/${encodeURIComponent(repo.name)}`;
  const runs = yield* readRuns(token, path, before?.runs);

  if (!runs.page) {
    return { denied: true, nearLimit: runs.nearLimit } as const;
  }

  if (runs.nearLimit) {
    return yield* pause;
  }

  const active = runs.page.value.workflow_runs;
  const start = active.length > 2 ? (before?.nextRun ?? 0) % active.length : 0;
  const selected = [...active.slice(start), ...active.slice(0, start)].slice(0, 2);
  const jobs = new Map<number, RunJobs>();

  for (const run of active) {
    const saved = before?.jobs.get(run.id);

    const reading = selected.includes(run)
      ? yield* readJobPages(token, path, run.id, saved?.pages ?? []).pipe(
          Effect.catchIf(isUnavailable, () => Effect.succeed(saved)),
        )
      : saved;

    if (reading && "denied" in reading) {
      return reading;
    }

    if (reading) {
      jobs.set(run.id, reading);
    }
  }

  return { repo, runs: runs.page, jobs, nextRun: start + selected.length };
});

const pollOwner = Effect.fn("GithubJobs.pollOwner")(function* (
  account: GithubConnection,
  previous: OwnerJobs | undefined,
) {
  const { owner, token } = account;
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
  const now = yield* DateTime.now;
  const deniedUntil = new Map(previous?.deniedUntil);

  for (const [name, retryAt] of deniedUntil) {
    if (DateTime.isLessThanOrEqualTo(retryAt, now)) {
      deniedUntil.delete(name);
    }
  }

  const available = ({ name }: JobRepository) => !deniedUntil.has(name);

  const choice = selectRepositories(
    newest.nodes.filter(available),
    running,
    remaining.filter(available),
    pass,
    now,
  );

  for (const [name, { runs }] of checked) {
    if (!runs.value.workflow_runs.length && !choice.selected.some((repo) => repo.name === name)) {
      checked.delete(name);
    }
  }

  const state = { checked, deniedUntil, pass, remaining, cursor };

  for (const repo of choice.selected) {
    const result = yield* Effect.result(pollRepository(account, repo, checked.get(repo.name)));

    if (Result.isFailure(result)) {
      if (isUnavailable(result.failure)) {
        continue;
      }

      if (result.failure.reason === "RateLimited") {
        return { state, failure: result.failure };
      }

      return yield* result.failure;
    }

    const reading = result.success;

    if ("denied" in reading) {
      checked.delete(repo.name);
      deniedUntil.set(repo.name, DateTime.add(yield* DateTime.now, { hours: 1 }));

      if (reading.nearLimit) {
        return { state, failure: pause };
      }
    } else {
      checked.set(repo.name, reading);
    }
  }

  return { state: { ...state, pass: pass + 1, remaining: choice.remaining }, failure: null };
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

      if (!account) {
        return;
      }

      if (limits.nearLimit || limits.failure?.reason === "RateLimited") {
        yield* SubscriptionRef.update(readings, (state) => ({
          ...state,
          failure: rateLimited("GitHub", Duration.minutes(1)),
        }));

        return;
      }

      const result = yield* Effect.result(pollOwner(account, owners.get(account.owner)));
      const updated = new Map(owners);

      if (Result.isSuccess(result) && result.success) {
        updated.set(account.owner, result.success.state);
      } else if (Result.isSuccess(result) || result.failure.reason === "TokenRejected") {
        updated.delete(account.owner);
      }

      yield* SubscriptionRef.set(readings, {
        settings,
        owners: updated,
        next: (next + 1) % settings.connections.length,
        failure: Result.isFailure(result) ? result.failure : (result.success?.failure ?? null),
      });
    }),
    interval,
    freshFor: interval,
    task: "Reading GitHub Actions jobs",
  });
});
