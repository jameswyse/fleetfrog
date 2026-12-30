import type { PullRequestRow } from "@fleetfrog/protocol/dashboard/pullRequests";

import type { Page, WorkflowRuns } from "./githubJobsApi.ts";

export interface ActionReading {
  readonly head: string | undefined;
  readonly page: Page<WorkflowRuns> | undefined;
  readonly needsAccess: boolean;
}

export function actionsForHead(
  reading: ActionReading | undefined,
  sha: string,
): NonNullable<PullRequestRow["actions"]> {
  if (!sha || (reading?.head && reading.head !== sha)) {
    return "unavailable";
  }

  if (!reading?.page) {
    return reading?.needsAccess ? "needs-access" : "unavailable";
  }

  const { total_count, workflow_runs } = reading.page.value;
  const latest = new Map<string, (typeof workflow_runs)[number]>();

  for (const run of workflow_runs) {
    if (run.head_sha !== sha) {
      if (reading.head) {
        return "unavailable";
      }

      continue;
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
