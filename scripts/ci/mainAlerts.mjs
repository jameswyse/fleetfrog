import { execFileSync } from "node:child_process";

import {
  failingTitle,
  failingWorkflow,
  lastPassing,
  latestResult,
  waitingMacJobs,
  waitingTitle,
} from "./mainAlertRules.mjs";

const label = "main-alert";
const repository = process.env.GITHUB_REPOSITORY;
const dryRun = process.argv.includes("--dry-run");

function api(path, ...fields) {
  return JSON.parse(
    execFileSync("gh", ["api", `repos/${repository}/${path}`, ...fields], {
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    }),
  );
}

const jobsOf = (run) => api(`actions/runs/${run.id}/jobs?per_page=100`).jobs;

const reported = api(`issues?labels=${label}&state=all&sort=created&direction=desc&per_page=100`);

const earlier = (title) => ({
  open: reported.find((issue) => issue.title === title && issue.state === "open"),
  lastReported: reported.find((issue) => issue.title === title),
});

function report(alert) {
  console.log(JSON.stringify(alert ?? { nothing: true }, null, 2));

  if (dryRun || !alert) {
    return;
  }

  if (api("labels?per_page=100").every((existing) => existing.name !== label)) {
    api("labels", "-f", `name=${label}`, "-f", "color=b60205");
  }

  api(
    "issues",
    "-f",
    `title=${alert.title}`,
    "-f",
    `body=${alert.body}`,
    "-f",
    `labels[]=${label}`,
    "-f",
    `assignees[]=${process.env.GITHUB_REPOSITORY_OWNER}`,
  );
}

for (const file of process.env.WATCHED_WORKFLOWS.split(" ")) {
  const workflow = api(`actions/workflows/${file}`).name;

  const runs = api(
    `actions/workflows/${file}/runs?branch=main&event=push&status=completed&per_page=100`,
  ).workflow_runs;

  const latest = latestResult(runs);

  report(
    failingWorkflow({
      workflow,
      latest,
      jobs: latest ? jobsOf(latest) : [],
      passing: lastPassing(runs),
      ...earlier(failingTitle(workflow)),
    }),
  );
}

const runner = process.env.MAC_RUNNER;

if (runner) {
  const runs = ["queued", "in_progress"]
    .flatMap((status) => api(`actions/runs?status=${status}&per_page=100`).workflow_runs)
    .filter((run) => run.head_repository?.full_name === repository);

  const jobs = [...new Map(runs.map((run) => [run.id, run])).values()].flatMap(jobsOf);

  report(waitingMacJobs({ jobs, runner, now: Date.now(), ...earlier(waitingTitle) }));
}
