import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { assert, test } from "ubqtest";

import { testEffect } from "@fleetfrog/testing/effectTest";

import { testSandboxReadings } from "../testSandboxReadings.ts";
import { testExeDev } from "./testExeDev.ts";

const gibibyte = 1024 ** 3;
const now = "2026-12-05T09:30:00Z";

const setUp = Effect.fnUntraced(function* (vms: Parameters<typeof testExeDev>[1]) {
  yield* TestClock.setTime(Date.parse(now));
  const exe = testExeDev("exe1.seed", vms);

  const {
    exeDev: { until, current },
    open,
  } = yield* testSandboxReadings({ exeDev: exe });

  return { ...exe, until, current, open };
});

test(
  "a running VM shows its size and latest readings, and nothing exe.dev doesn't report",
  testEffect(() =>
    Effect.gen(function* () {
      const { open, requests, until } = yield* setUp([
        {
          name: "greenhouse",
          cpus: 2,
          memoryBytes: 4 * gibibyte,
          samples: [
            { timestamp: "2026-12-05T09:28:00Z", cores: 1.5 },
            { timestamp: "2026-12-05T09:18:00Z", cores: 0.1 },
          ],
        },
      ]);

      yield* open;
      const { reading } = yield* until((current) => current.reading !== null);

      assert.deepEqual(reading?.awake, [
        {
          id: "greenhouse",
          name: "greenhouse",
          vcpus: 2,
          memoryBytes: 4 * gibibyte,
          startedWith: null,
          dollarsThisMonth: null,
          awakeSince: null,
          stops: null,
          dollarsPerHour: null,
          usage: { cpuShare: 0.75, memoryShare: 0.25 },
          disk: { share: 0.25, totalBytes: 20_000_000_000 },
        },
      ]);
      assert.equal(reading?.thisMonth, null);
      assert.deepEqual(requests, [
        { command: "ls", method: "POST", redirect: "manual" },
        { command: "stat greenhouse", method: "POST", redirect: "manual" },
      ]);
    }),
  ),
);

test(
  "a VM that isn't running keeps exe.dev's word for its state and isn't measured",
  testEffect(() =>
    Effect.gen(function* () {
      const { open, requests, until } = yield* setUp([
        { name: "compost", status: "paused", samples: [{ timestamp: now }] },
        { name: "trellis", status: "stopped" },
      ]);

      yield* open;
      const { reading } = yield* until((current) => current.reading !== null);

      assert.deepEqual(reading?.awake, []);
      assert.deepEqual(
        reading?.notAwake.map(({ name, state, vcpus }) => [name, state, vcpus]),
        [
          ["compost", "paused", null],
          ["trellis", "stopped", null],
        ],
      );
      assert.deepEqual(
        requests.map(({ command }) => command),
        ["ls"],
      );
    }),
  ),
);

test(
  "readings that are missing, old or without a total are left out",
  testEffect(() =>
    Effect.gen(function* () {
      const { open, until } = yield* setUp([
        { name: "new", samples: null },
        { name: "quiet", samples: [{ timestamp: "2026-12-05T06:00:00Z" }] },
        { name: "diskless", samples: [{ timestamp: now, filesystemGb: 0 }] },
      ]);

      yield* open;
      const { reading } = yield* until((current) => current.reading !== null);

      assert.deepEqual(
        reading?.awake.map(({ name, usage, disk }) => [name, usage?.cpuShare ?? null, disk]),
        [
          ["new", null, null],
          ["quiet", null, null],
          ["diskless", 0.25, null],
        ],
      );
    }),
  ),
);

for (const [how, spoil] of [
  ["can't run stat", (exe: ReturnType<typeof testExeDev>) => exe.refuseWith(403, "stat")],
  ["gets no answer to stat", (exe: ReturnType<typeof testExeDev>) => exe.neverAnswer("stat")],
] as const) {
  test(
    `a token that ${how} still lists the VMs`,
    testEffect(() =>
      Effect.gen(function* () {
        const exe = yield* setUp([{ name: "greenhouse", cpus: 2, samples: [{ timestamp: now }] }]);
        spoil(exe);
        yield* exe.open;
        yield* TestClock.adjust("5 seconds");
        const { reading, failure } = yield* exe.until((current) => current.reading !== null);

        assert.equal(failure, null);
        assert.match(reading?.awake, [{ name: "greenhouse", vcpus: 2, usage: null, disk: null }]);
      }),
    ),
  );
}

test(
  "VMs are listed every ten seconds, and measured less often once they have readings",
  testEffect(() =>
    Effect.gen(function* () {
      const { open, requests, until } = yield* setUp([
        { name: "greenhouse", samples: [{ timestamp: now }] },
        { name: "new", samples: null },
      ]);

      const asked = (command: string) =>
        requests.filter((request) => request.command === command).length;

      const readAgain = Effect.fnUntraced(function* () {
        const listed = asked("ls");
        yield* TestClock.adjust("10 seconds");
        yield* until(() => asked("ls") > listed);
      });

      yield* open;
      yield* until(({ reading }) => reading !== null);
      yield* readAgain();
      yield* readAgain();
      assert.deepEqual([asked("ls"), asked("stat greenhouse")], [3, 1]);

      yield* TestClock.adjust("1 minute");
      yield* until(() => asked("stat new") > 1);
      assert.equal(asked("stat greenhouse"), 1);

      yield* TestClock.adjust("5 minutes");
      yield* until(() => asked("stat greenhouse") > 1);
    }),
  ),
);

test(
  "a limit exe.dev sets on the token pauses reading and keeps the last answer",
  testEffect(() =>
    Effect.gen(function* () {
      const { answerAgain, open, refuseWith, requests, until } = yield* setUp([
        { name: "greenhouse", status: "paused" },
      ]);

      yield* open;
      yield* until(({ reading }) => reading !== null);
      refuseWith(429);
      yield* TestClock.adjust("10 seconds");
      const { reading, failure } = yield* until((current) => current.failure !== null);

      assert.equal(failure?.reason, "RateLimited");
      assert.equal(reading?.notAwake.length, 1);

      answerAgain();
      const asked = requests.length;
      yield* TestClock.adjust("59 seconds");
      assert.equal(requests.length, asked);

      yield* TestClock.adjust("1 second");
      yield* until((current) => current.failure === null);
    }),
  ),
);

const running = (count: number) =>
  Array.from({ length: count }, (_, index) => ({
    name: `bed-${index}`,
    samples: [{ timestamp: now }],
  }));

test(
  "a limit on measuring VMs pauses every request, and the VMs still show",
  testEffect(() =>
    Effect.gen(function* () {
      const { answerAgain, open, refuseWith, requests, until } = yield* setUp(running(20));
      refuseWith(429, "stat", 180);

      yield* open;
      const { reading, failure } = yield* until((current) => current.reading !== null);

      assert.equal(failure?.reason, "RateLimited");
      assert.equal(reading?.awake.length, 20);
      assert.lessThan(requests.length, 7);

      answerAgain();
      const asked = requests.length;
      yield* TestClock.adjust("179 seconds");
      assert.equal(requests.length, asked);

      yield* TestClock.adjust("1 second");
      const later = yield* until((current) => current.failure === null);
      assert.equal(later.reading?.awake.filter(({ usage }) => usage !== null).length, 20);
    }),
  ),
);

test(
  "many VMs show even when exe.dev never answers with their readings",
  testEffect(() =>
    Effect.gen(function* () {
      const { neverAnswer, open, until } = yield* setUp(running(40));
      neverAnswer("stat");

      yield* open;
      yield* TestClock.adjust("10 seconds");
      const { reading, failure } = yield* until((current) => current.reading !== null);

      assert.equal(failure, null);
      assert.equal(reading?.awake.length, 40);
    }),
  ),
);
