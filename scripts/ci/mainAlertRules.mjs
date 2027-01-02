const waitLimitMinutes = 20;

const passed = (run) => run.conclusion === "success";
const failed = (run) => ["failure", "timed_out", "startup_failure"].includes(run.conclusion);

const neverStarted = (job) => job.conclusion === "cancelled" && job.steps.length === 0;

const stopped = (job) =>
  ["failure", "timed_out", "cancelled"].includes(job.conclusion) && !neverStarted(job);

const after = (issue, time) => !issue || Date.parse(time) > Date.parse(issue.created_at);

export const waitingTitle = "Mac jobs are waiting for a runner";

export const failingTitle = (workflow) => `${workflow} is failing on main`;

export const latestResult = (runs) => runs.find((run) => passed(run) || failed(run));

export const lastPassing = (runs) => runs.find(passed);

export function failingWorkflow({ workflow, latest, jobs, passing, open, lastReported }) {
  if (!latest || !failed(latest) || open || !after(lastReported, latest.updated_at)) {
    return undefined;
  }

  const stoppedJobs = jobs.filter(stopped);

  if (stoppedJobs.length === 0 && jobs.some(neverStarted)) {
    return undefined;
  }

  return {
    title: failingTitle(workflow),
    body: [
      `[${workflow} run ${latest.run_number}](${latest.html_url}) failed on \`main\` at ${latest.head_sha.slice(0, 9)}.`,
      stoppedJobs.length > 0
        ? `Jobs that didn't pass:\n${stoppedJobs.map((job) => `- ${job.name}`).join("\n")}`
        : "The run lists no job that failed.",
      passing
        ? `[Changes since the last passing run](${latest.repository.html_url}/compare/${passing.head_sha}...${latest.head_sha})`
        : "No earlier passing run was found.",
      "Close this issue once `main` is fixed. While it is open, later failures of this workflow open no new issue.",
      "A job that never got a runner doesn't count as a failure.",
    ].join("\n\n"),
  };
}

export function waitingMacJobs({ jobs, runner, now, open, lastReported }) {
  const onRunner = jobs.filter((job) => job.labels.includes(runner));

  if (open || onRunner.some((job) => job.status === "in_progress")) {
    return undefined;
  }

  const waiting = onRunner.filter(
    (job) =>
      job.status === "queued" &&
      now - Date.parse(job.created_at) > waitLimitMinutes * 60_000 &&
      after(lastReported, job.created_at),
  );

  if (waiting.length === 0) {
    return undefined;
  }

  const minutes = (job) => Math.floor((now - Date.parse(job.created_at)) / 60_000);

  return {
    title: waitingTitle,
    body: [
      `No job is running on the \`${runner}\` runner, and these have waited more than ${waitLimitMinutes} minutes for it:`,
      waiting.map((job) => `- [${job.name}](${job.html_url}), ${minutes(job)} minutes`).join("\n"),
      "To return them to GitHub's Macs, remove the `MAC_RUNNER` Actions variable, then cancel each waiting run and select **Re-run all jobs**.",
      "Close this issue once jobs are running again. While it is open, later waits open no new issue.",
    ].join("\n\n"),
  };
}
