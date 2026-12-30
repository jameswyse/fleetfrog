import { assert, test } from "ubqtest";

import { actionsForHead } from "./pullRequestActions.ts";

import type { WorkflowRuns } from "./githubJobsApi.ts";

const passed = {
  event: "pull_request",
  head_sha: "tip",
  workflow_id: 12,
  run_number: 3,
  run_attempt: 2,
  status: "completed",
  conclusion: "success",
};

const failed = { ...passed, conclusion: "failure" };

function result(workflow_runs: WorkflowRuns["workflow_runs"], total_count = workflow_runs.length) {
  return actionsForHead(
    {
      pages: new Map([["tip", { etag: undefined, value: { total_count, workflow_runs } }]]),
      pending: new Set(),
      interrupted: new Set(),
      needsAccess: false,
    },
    "tip",
  );
}

test("only the latest attempt of each workflow on this head counts", () => {
  const previous = [
    { ...failed, run_number: 2, run_attempt: 3 },
    { ...failed, run_attempt: 1 },
  ];

  assert.equal(result([passed, ...previous]), "passed");
  assert.equal(result([...previous, passed]), "passed");
  assert.equal(result([passed, { ...failed, workflow_id: 13 }]), "failed");
  assert.equal(result([passed, { ...failed, event: "push", run_number: 2 }]), "failed");
  assert.equal(result([{ ...failed, run_number: 4 }, passed]), "failed");
  assert.equal(result([{ ...passed, status: "queued", conclusion: null }]), "running");
  assert.equal(result([{ ...failed, head_sha: "other" }]), "unavailable");
});

test("an incomplete reading and skipped or cancelled workflows cannot report success", () => {
  assert.equal(result([passed], 101), "partial");
  assert.equal(result([], 101), "partial");
  assert.equal(result([failed], 101), "failed");
  assert.equal(result([{ ...passed, conclusion: "cancelled" }]), "partial");
  assert.equal(result([{ ...passed, conclusion: "skipped" }]), "skipped");
  assert.equal(result([{ ...passed, conclusion: null }]), "partial");
});
