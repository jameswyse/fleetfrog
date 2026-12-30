import { Duration, Effect, Result } from "effect";

import { readWorkflowRuns } from "./githubJobsApi.ts";

import type { PullRequestRow } from "@fleetfrog/protocol/dashboard/pullRequests";

import type { Page, WorkflowRuns } from "./githubJobsApi.ts";

export interface ActionReading {
  readonly pages: ReadonlyMap<string, Page<WorkflowRuns>>;
  readonly pending: ReadonlySet<string>;
  readonly interrupted: ReadonlySet<string>;
  readonly needsAccess: boolean;
}

export const readActions = Effect.fn("GitHub.readActions")(function* (
  token: string,
  path: string,
  heads: ReadonlySet<string>,
  previous: ActionReading | undefined,
  budget: Duration.Duration,
) {
  const pages = new Map([...(previous?.pages ?? [])].filter(([sha]) => heads.has(sha)));
  const interrupted = new Set([...(previous?.interrupted ?? [])].filter((sha) => heads.has(sha)));
  const untried = heads.values().filter((sha) => !pages.has(sha) && !interrupted.has(sha));
  const pending = new Set([...untried, ...interrupted, ...pages.keys()]);

  const read = Effect.fnUntraced(function* (sha: string) {
    pending.delete(sha);
    interrupted.delete(sha);
    interrupted.add(sha);

    const runs = yield* readWorkflowRuns(token, path, sha, pages.get(sha)).pipe(
      Effect.catchIf(
        (error) => error.reason === "Unavailable",
        () => Effect.void,
      ),
    );

    if (runs?.page) {
      pages.delete(sha);
      pages.set(sha, runs.page);
      interrupted.delete(sha);
    }

    if (runs && (runs.nearLimit || !runs.page)) {
      return yield* Effect.fail({
        nearLimit: runs.nearLimit,
        needsAccess: runs.needsAccess === true,
      });
    }

    return Boolean(runs?.page);
  });

  const first =
    pending.values().find((sha) => !interrupted.has(sha)) ?? pending.values().next().value;

  const [elapsed, result] = yield* (
    first && Duration.isPositive(budget)
      ? read(first).pipe(
          Effect.flatMap((granted) =>
            granted
              ? Effect.forEach(pending, read, { concurrency: 3, discard: true })
              : Effect.void,
          ),
          Effect.timeoutOption(budget),
        )
      : Effect.void
  ).pipe(Effect.result, Effect.timed);

  const stop = Result.isFailure(result) ? result.failure : undefined;
  const response = stop && "needsAccess" in stop ? stop : undefined;

  return {
    reading: { pages, pending, interrupted, needsAccess: response?.needsAccess ?? false },
    elapsed,
    nearLimit: response?.nearLimit ?? false,
    failure: stop && "reason" in stop ? stop : undefined,
  };
});

export function actionsForHead(
  reading: ActionReading | undefined,
  sha: string,
): NonNullable<PullRequestRow["actions"]> {
  if (reading?.needsAccess) {
    return "needs-access";
  }

  const page = reading?.pages.get(sha);

  if (!page || reading?.pending.has(sha) || reading?.interrupted.has(sha)) {
    return "unavailable";
  }

  const { total_count, workflow_runs } = page.value;
  const latest = new Map<string, (typeof workflow_runs)[number]>();

  for (const run of workflow_runs) {
    if (run.head_sha !== sha) {
      return "unavailable";
    }

    const key = `${run.workflow_id}/${run.event}`;
    const previous = latest.get(key);

    if (
      !previous ||
      run.run_number > previous.run_number ||
      (run.run_number === previous.run_number && run.run_attempt > previous.run_attempt)
    ) {
      latest.set(key, run);
    }
  }

  const runs = [...latest.values()];

  if (
    runs.some(
      ({ conclusion }) =>
        conclusion === "failure" || conclusion === "timed_out" || conclusion === "startup_failure",
    )
  ) {
    return "failed";
  }

  if (runs.some(({ status }) => status !== "completed")) {
    return "running";
  }

  if (
    total_count !== workflow_runs.length ||
    runs.some(
      ({ conclusion }) =>
        conclusion !== "success" && conclusion !== "skipped" && conclusion !== "neutral",
    )
  ) {
    return "partial";
  }

  if (!runs.length) {
    return "none";
  }

  return runs.some(({ conclusion }) => conclusion === "success") ? "passed" : "skipped";
}
