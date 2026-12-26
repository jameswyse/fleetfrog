import { DateTime } from "effect";

import {
  RunnerType,
  largerRunners,
  runnerRates,
  sameRunner,
  type RunnerPrices,
  type RunningJob,
} from "@fleetfrog/protocol/domain/runnerPrices";

import type { ConnectedSandboxProvider } from "@fleetfrog/protocol/domain/sandbox";

import type { Jobs, Runs } from "./githubJobsApi.ts";

export function runningJob(
  owner: string,
  repository: string,
  run: Runs["workflow_runs"][number],
  job: Jobs["jobs"][number],
  prices: RunnerPrices,
): (RunningJob & { readonly runnerName: string | null }) | null {
  const labels = job.labels.map((label) => label.toLowerCase());

  if (job.status !== "in_progress" || job.started_at === null || labels.includes("boat")) {
    return null;
  }

  const custom = prices.find(
    ({ runner }) => runner._tag === "Label" && labels.includes(runner.name.toLowerCase()),
  );

  const hosted = job.runner_group_name === "GitHub Actions";

  if (!hosted && !custom) {
    return null;
  }

  const known = hosted
    ? RunnerType.literals.find((name) =>
        runnerRates[name].labels.some((label) => labels.includes(label)),
      )
    : undefined;

  const standard = known && !largerRunners.some((name) => name === known);
  const publicRepo = !run.repository.private;
  const rate = known && runnerRates[known];

  const replacement =
    known && prices.find(({ runner }) => sameRunner(runner, { _tag: "BuiltIn", name: known }));

  const price =
    standard && publicRepo ? 0 : (custom?.price ?? replacement?.price ?? rate?.price ?? null);

  const typical = publicRepo ? { cores: 4, memory: 16 } : { cores: 2, memory: 8 };
  const resources = rate && "cores" in rate ? rate : standard ? typical : null;

  return {
    id: job.id,
    job: job.name,
    workflow: run.name ?? "GitHub Actions",
    repository: `${owner}/${repository}`,
    branch: run.head_branch,
    startedAt: job.started_at,
    label: custom?.runner.name ?? job.labels.join(", "),
    runnerName: job.runner_name,
    price,
    cores: resources?.cores ?? null,
    memory: resources?.memory ?? null,
  };
}

export function withoutBoat(
  jobs: ReadonlyArray<RunningJob & { readonly runnerName: string | null }>,
  connected: ReadonlyArray<ConnectedSandboxProvider>,
) {
  const boat = connected.find(({ provider }) => provider === "boat")?.reading;

  const names = new Set(
    boat ? boat.awake.filter(({ ciRunner }) => ciRunner).map(({ name }) => name.toLowerCase()) : [],
  );

  return jobs.flatMap(({ runnerName, ...job }) =>
    runnerName && names.has(runnerName.toLowerCase()) ? [] : [job],
  );
}

export function demoJobs(now: DateTime.Utc, prices: RunnerPrices) {
  return [
    {
      id: 101,
      name: "Integration tests",
      label: "ubuntu-latest",
      minutes: 6,
      privateRepo: true,
    },
    { id: 102, name: "Check types", label: "windows-latest", minutes: 3, privateRepo: false },
  ].flatMap(({ id, name, label, minutes, privateRepo }) => {
    const job = runningJob(
      "lilypad-hq",
      privateRepo ? "api" : "docs",
      { id, name: "CI", head_branch: "main", repository: { private: privateRepo } },
      {
        id,
        name,
        labels: [label],
        runner_name: `garden-${id}`,
        runner_group_name: "GitHub Actions",
        started_at: DateTime.subtract(now, { minutes }),
        status: "in_progress",
      },
      prices,
    );

    return job ? [job] : [];
  });
}
