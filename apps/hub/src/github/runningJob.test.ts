import { DateTime } from "effect";
import { assert, test } from "ubqtest";

import { estimatedDollars, type RunnerPrices } from "@fleetfrog/protocol/domain/runnerPrices";

import { runningJob, withoutBoat } from "./runningJob.ts";

const repo = "lilypad-api";
const run = { id: 15, name: "CI", head_branch: "main", repository: { private: true } };

const job = {
  id: 32,
  name: "Test",
  runner_name: "garden",
  runner_group_name: "GitHub Actions",
  labels: ["ubuntu-latest"],
  status: "in_progress",
  started_at: DateTime.makeUnsafe(0),
};

const prices: RunnerPrices = [
  { runner: { _tag: "BuiltIn", name: "Linux x64" }, price: 0.009 },
  { runner: { _tag: "Label", name: "Orchard-Large" }, price: 0.012 },
  { runner: { _tag: "Label", name: "boat" }, price: 0.002 },
];

test("estimates round each job up to a whole minute and apply the admin's price", () => {
  const linux = runningJob("lily-pond", repo, run, job, []);
  assert(linux !== null);
  assert.match(linux, { price: 0.006, cores: 2, memory: 8 });
  assert.equal(estimatedDollars(linux, 2_000), 0.006);
  assert.equal(estimatedDollars(linux, 60_000), 0.006);
  assert.equal(estimatedDollars(linux, 60_001), 0.012);
  assert.match(runningJob("lily-pond", repo, run, job, prices), { price: 0.009 });
});

test("public standard jobs are free, larger runners are charged and unknown labels have no price", () => {
  const publicRun = { ...run, repository: { private: false } };

  const withLabel = (label: string) =>
    runningJob("lily-pond", repo, publicRun, { ...job, labels: [label] }, prices);

  assert.match(withLabel("ubuntu-latest"), { price: 0, cores: 4, memory: 16 });
  assert.match(withLabel("macos-26-xlarge"), { price: 0.102, cores: 5, memory: 14 });
  assert.match(runningJob("lily-pond", repo, run, { ...job, runner_name: null }, []), {
    price: 0.006,
  });
  assert.match(withLabel("unlisted"), { price: null, cores: null, memory: null });
});

test("custom labels opt other runners in, except Boat, and only started jobs count", () => {
  const self = { ...job, runner_group_name: "Default" };

  const withLabel = (label: string) =>
    runningJob(
      "lily-pond",
      repo,
      { ...run, repository: { private: false } },
      { ...self, labels: ["self-hosted", label] },
      prices,
    );

  assert.equal(withLabel("ubuntu-latest"), null);
  assert.equal(withLabel("BOAT"), null);
  assert.match(withLabel("orchard-large"), { price: 0.012, cores: null, memory: null });
  assert.equal(runningJob("lily-pond", repo, run, { ...job, status: "completed" }, prices), null);
  assert.equal(runningJob("lily-pond", repo, run, { ...job, started_at: null }, prices), null);
});

test("Boat takes precedence over a matching runner name, even for an opted-in label", () => {
  const custom = runningJob(
    "lily-pond",
    repo,
    run,
    { ...job, runner_group_name: "Default", labels: ["orchard-large"] },
    prices,
  );

  assert(custom !== null);
  assert.equal(withoutBoat([custom], []).length, 1);

  const runner = {
    id: "garden",
    name: "Garden",
    ciRunner: true,
    vcpus: null,
    memoryBytes: null,
    startedWith: null,
    dollarsThisMonth: null,
    awakeSince: null,
    stops: null,
    dollarsPerHour: null,
    usage: null,
    disk: null,
  };

  const withBoat = (ciRunner: boolean) =>
    withoutBoat(
      [custom],
      [
        {
          provider: "boat",
          failure: null,
          reading: {
            readAt: job.started_at,
            awake: [{ ...runner, ciRunner }],
            notAwake: [],
            ended: [],
            thisMonth: null,
          },
        },
      ],
    );

  assert.deepEqual(withBoat(true), []);
  assert.equal(withBoat(false).length, 1);
});
