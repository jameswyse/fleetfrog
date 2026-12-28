import { DateTime, Duration, Effect, Fiber, SubscriptionRef } from "effect";
import { TestClock } from "effect/testing";
import { assert, test } from "ubqtest";

import { testEffect } from "@fleetfrog/testing/effectTest";

import { testSandboxReadings } from "../testSandboxReadings.ts";
import { testBoat } from "./testBoat.ts";

import type { SandboxReadings } from "../sandboxConnections.ts";

const measuredDisk = { share: 0.184, totalBytes: 50_000_000_000 };

const setUp = Effect.fnUntraced(function* () {
  const boat = testBoat("boat_seed", [
    { name: "greenhouse", awakeSince: "2026-12-05T08:00:00Z", dollars: 1.5 },
    { name: "wilted", state: "error" },
    { name: "compost", stoppedAt: "2026-12-03T08:00:00Z", dollars: 9 },
    { name: "seedling", awakeSince: "2026-12-02T08:00:00Z", dollars: 4 },
  ]);

  const {
    boat: { store, until, current },
    open,
  } = yield* testSandboxReadings({ boat });

  return { ...boat, connection: store.connection, until, current, open };
});

const names = (awake: ReadonlyArray<{ readonly name: string }> | undefined) =>
  awake?.map(({ name }) => name);

test(
  "only awake sandboxes are kept, longest first, with what they cost this month",
  testEffect(() =>
    Effect.gen(function* () {
      const { open, pagesOf, requests, until } = yield* setUp();
      pagesOf(1);
      yield* open;
      const { reading } = yield* until((current) => current.reading !== null);

      assert.deepEqual(
        reading?.awake.map(({ name, dollarsThisMonth }) => [name, dollarsThisMonth]),
        [
          ["seedling", 4],
          ["greenhouse", 1.5],
        ],
      );
      assert.deepEqual(reading?.thisMonth, {
        since: DateTime.makeUnsafe("2026-12-01T00:00:00Z"),
        dollars: 25.2,
      });
      assert(
        requests.every(
          ({ url, redirect }) => url.origin === "https://boat.dev" && redirect === "manual",
        ),
      );
    }),
  ),
);

test(
  "a sandbox that starts while a dashboard is open shows within ten seconds",
  testEffect(() =>
    Effect.gen(function* () {
      const { open, sandboxes, until } = yield* setUp();
      yield* open;
      yield* until(({ reading }) => reading !== null);

      sandboxes.push({ name: "sprout", awakeSince: "2026-12-06T08:00:00Z", dollars: 0 });
      yield* TestClock.adjust("10 seconds");
      const { reading } = yield* until((current) => current.reading?.awake.length === 3);
      assert.deepEqual(names(reading?.awake), ["seedling", "greenhouse", "sprout"]);
    }),
  ),
);

test(
  "Boat gets a minute to recover from a failure",
  testEffect(() =>
    Effect.gen(function* () {
      const { answerAgain, open, refuseWith, requests, until } = yield* setUp();
      refuseWith(503, "service_unavailable", "/api/v1/sandboxes/costs");
      yield* open;
      yield* until(({ failure }) => failure !== null);
      answerAgain();
      const asked = requests.length;

      yield* TestClock.adjust("59 seconds");
      assert.equal(requests.length, asked);

      yield* TestClock.adjust("1 second");
      yield* until(({ failure }) => failure === null);
    }),
  ),
);

test(
  "a failure keeps the last answer and its age until Boat answers again",
  testEffect(() =>
    Effect.gen(function* () {
      const { answerAgain, open, refuseWith, sandboxes, until } = yield* setUp();
      yield* open;
      const first = yield* until(({ reading }) => reading !== null);

      sandboxes.length = 0;
      refuseWith(503, "service_unavailable", "/api/v1/sandboxes/costs");
      yield* TestClock.adjust("10 seconds");
      const failed = yield* until(({ failure }) => failure !== null);

      assert.deepEqual(names(failed.reading?.awake), ["seedling", "greenhouse"]);
      assert.deepEqual(failed.reading?.readAt, first.reading?.readAt);

      answerAgain();
      yield* TestClock.adjust("1 minute");
      const recovered = yield* until(({ failure }) => failure === null);
      assert.deepEqual(recovered.reading?.awake, []);
    }),
  ),
);

test(
  "disconnecting forgets what Boat answered",
  testEffect(() =>
    Effect.gen(function* () {
      const { connection, open, until } = yield* setUp();
      yield* open;
      yield* until(({ reading }) => reading !== null);

      yield* SubscriptionRef.set(connection, null);
      const { reading, failure } = yield* until((current) => current.reading === null);
      assert.deepEqual({ reading, failure }, { reading: null, failure: null });
    }),
  ),
);

const openAt = Effect.fnUntraced(function* (
  time: string,
  { connection, open, until }: Effect.Success<ReturnType<typeof setUp>>,
) {
  const connected = yield* SubscriptionRef.get(connection);
  yield* SubscriptionRef.set(connection, null);
  yield* TestClock.setTime(Date.parse(time));
  yield* SubscriptionRef.set(connection, connected);
  const dashboard = yield* open;
  yield* until(({ reading }) => reading !== null);

  return dashboard;
});

const nextReading = Effect.fnUntraced(function* ({
  until,
  current,
}: Effect.Success<ReturnType<typeof setUp>>) {
  const { reading: earlier } = yield* current;
  yield* TestClock.adjust("10 seconds");

  return yield* until(({ reading }) => reading !== earlier);
});

const endings = ({ reading }: SandboxReadings) =>
  reading?.ended.map(({ name, endedAt }) => [name, DateTime.formatIso(endedAt)]);

test(
  "Boat identifies runners by their GitHub CI label, even when renamed or ended",
  testEffect(() =>
    Effect.gen(function* () {
      const boat = yield* setUp();
      const awakeSince = "2026-12-05T08:00:00Z";
      const stoppedAt = "2026-12-05T08:30:00Z";
      const labels = { ci: "github", "ci-job": "build", "ci-repo": "owner/repo" };
      boat.sandboxes.push(
        { name: "builder", awakeSince, labels },
        { name: "ci-manual", awakeSince, labels: null },
        { name: "finished", stoppedAt, labels },
        { name: "ci-other", stoppedAt, labels: { ci: "other" } },
      );
      yield* openAt("2026-12-05T09:30:00Z", boat);
      const { reading } = yield* boat.current;
      assert.deepEqual(names(reading?.awake.filter((row) => row.ciRunner)), ["builder"]);
      assert.deepEqual(names(reading?.ended.filter((row) => row.ciRunner)), ["finished"]);
      assert.notContains(JSON.stringify(reading), "owner/repo");

      boat.remove("builder");
      const deleted = yield* nextReading(boat);
      assert.deepEqual(names(deleted.reading?.ended.filter((row) => row.ciRunner)), [
        "builder",
        "finished",
      ]);
    }),
  ),
);

test(
  "an awake sandbox has its size, price, creator, key and readings, and one that never stops itself comes first",
  testEffect(() =>
    Effect.gen(function* () {
      const boat = yield* setUp();
      boat.sandboxes.length = 0;
      boat.sandboxes.push(
        {
          name: "trellis",
          awakeSince: "2026-12-05T08:00:00Z",
          stopsAt: "2026-12-05T10:00:00Z",
          startedWith: "Nightly tests",
          multiplier: 2,
          sampledAt: "2026-12-05T09:29:40Z",
        },
        { name: "pergola", awakeSince: "2026-12-05T09:00:00Z", stopsAt: null },
      );
      yield* openAt("2026-12-05T09:30:00Z", boat);
      const { reading } = yield* boat.current;

      assert.match(reading?.awake, [
        {
          name: "pergola",
          createdBy: "morgan@example.com",
          stops: { _tag: "OnlyWhenAsked" },
          startedWith: null,
          usage: null,
        },
        {
          name: "trellis",
          stops: { _tag: "At", time: DateTime.makeUnsafe("2026-12-05T10:00:00Z") },
          startedWith: "Nightly tests",
          createdBy: "morgan@example.com",
          vcpus: 8,
          memoryBytes: 17_179_869_184,
          dollarsPerHour: 0.072,
          usage: { cpuShare: 0.125, memoryShare: 0.312 },
          disk: measuredDisk,
        },
      ]);
    }),
  ),
);

test(
  "readings Boat refuses, or took before the sandbox last started, are left out",
  testEffect(() =>
    Effect.gen(function* () {
      const boat = yield* setUp();
      const sampledAt = "2026-12-05T07:00:00Z";
      boat.sandboxes.length = 0;
      boat.sandboxes.push(
        { name: "refused", awakeSince: "2026-12-05T06:00:00Z", sampledAt },
        { name: "resumed", awakeSince: "2026-12-05T08:00:00Z", sampledAt },
        { name: "measured", awakeSince: "2026-12-05T06:00:00Z", sampledAt },
      );
      boat.refuseWith(403, "api_key_action_forbidden", "/api/v1/sandboxes/bx_refused/metrics");
      yield* openAt("2026-12-05T09:30:00Z", boat);
      const { reading, failure } = yield* boat.current;

      assert.equal(failure, null);
      assert.deepEqual(
        reading?.awake.flatMap(({ name, usage }) => (usage === null ? [] : [name])),
        ["measured"],
      );
    }),
  ),
);

test(
  "sandboxes that stopped in the last day are listed, latest first, with what they came to over their life",
  testEffect(() =>
    Effect.gen(function* () {
      const boat = yield* setUp();
      boat.sandboxes.push(
        {
          name: "yesterday",
          awakeSince: "2026-12-04T10:00:00Z",
          stoppedAt: "2026-12-04T10:30:00Z",
        },
        {
          name: "today",
          awakeSince: "2026-12-05T08:00:00Z",
          stoppedAt: "2026-12-05T08:05:00Z",
          multiplier: 2,
          seconds: 600,
          sampledAt: "2026-12-05T08:04:40Z",
          lifetime: { seconds: 7200, peakCpu: 91, peakMemoryBytes: 8 * 1024 ** 3 },
        },
        { name: "earlier", awakeSince: "2026-12-04T08:00:00Z", stoppedAt: "2026-12-04T09:00:00Z" },
      );
      yield* openAt("2026-12-05T09:30:00Z", boat);
      const current = yield* boat.current;

      assert.deepEqual(endings(current), [
        ["today", "2026-12-05T08:05:00.000Z"],
        ["yesterday", "2026-12-04T10:30:00.000Z"],
      ]);
      assert.deepEqual(current.reading?.ended[0]?.lifetime, {
        ranSeconds: 3600,
        peakCpuShare: 0.91,
        peakMemoryShare: 0.5,
      });
      assert.deepEqual(current.reading?.ended[0]?.disk, measuredDisk);

      const asked = () =>
        boat.requests.filter(({ url }) => url.pathname === "/api/v1/sandboxes/bx_today/usage");

      assert.equal(asked().length, 1);
      yield* nextReading(boat);
      assert.equal(asked().length, 1);
    }),
  ),
);

test(
  "a sandbox deleted after the hub saw it stays listed, with when it ended and what it came to",
  testEffect(() =>
    Effect.gen(function* () {
      const boat = yield* setUp();
      yield* openAt("2026-12-05T09:30:00Z", boat);

      boat.remove("greenhouse", {
        deletedAt: "2026-12-05T09:30:04.000Z",
        seconds: 14_400,
        dollars: 0.144,
      });
      boat.remove("seedling");
      const deleted = yield* nextReading(boat);
      assert.deepEqual(names(deleted.reading?.awake), []);

      assert.deepEqual(endings(deleted), [
        ["greenhouse", "2026-12-05T09:30:04.000Z"],
        ["seedling", "2026-12-05T09:30:00.000Z"],
      ]);
      assert.match(deleted.reading?.ended[0], {
        dollarsThisMonth: 0.144,
        lifetime: { ranSeconds: 14_400 },
      });
      assert(!deleted.reading?.ended[0]?.estimatedEnd);
      assert.equal(deleted.reading?.ended[1]?.estimatedEnd, true);
      assert.deepEqual(endings(yield* nextReading(boat)), endings(deleted));
    }),
  ),
);

test(
  "a deleted sandbox keeps its last disk reading through requests that fail",
  testEffect(() =>
    Effect.gen(function* () {
      const boat = yield* setUp();
      const [greenhouse] = boat.sandboxes;
      assert(greenhouse);
      boat.sandboxes[0] = { ...greenhouse, sampledAt: "2026-12-05T09:29:50Z" };
      yield* openAt("2026-12-05T09:30:00Z", boat);

      boat.refuseWith(503, "unavailable", "/api/v1/sandboxes/bx_greenhouse/metrics");
      yield* nextReading(boat);

      boat.refuseWith(503, "unavailable", "/api/v1/sandboxes/bx_greenhouse/usage");
      boat.remove("greenhouse", { deletedAt: "2026-12-05T09:30:14.000Z", seconds: 14_400 });
      yield* nextReading(boat);

      boat.answerAgain();
      const recovered = yield* nextReading(boat);
      assert.deepEqual(endings(recovered), [["greenhouse", "2026-12-05T09:30:14.000Z"]]);
      assert(!recovered.reading?.ended[0]?.estimatedEnd);
      assert.match(recovered.reading?.ended[0], {
        name: "greenhouse",
        lifetime: { ranSeconds: 14_400 },
        disk: measuredDisk,
      });
    }),
  ),
);

test(
  "deletion confirms the stop of an archiving sandbox with known usage",
  testEffect(() =>
    Effect.gen(function* () {
      const boat = yield* setUp();
      const [greenhouse] = boat.sandboxes;
      assert(greenhouse);
      const dashboard = yield* openAt("2026-12-05T09:30:00Z", boat);
      boat.sandboxes[0] = { ...greenhouse, state: "archiving" };
      const stopping = yield* nextReading(boat);
      assert(stopping.reading?.ended[0]?.lifetime);
      assert(stopping.reading.ended[0].estimatedEnd);

      const requests = () =>
        boat.requests.filter(({ url }) => url.pathname === "/api/v1/sandboxes/bx_greenhouse/usage")
          .length;

      const before = requests();
      yield* nextReading(boat);
      assert.equal(requests(), before);

      const metrics = () =>
        boat.requests.filter(
          ({ url }) => url.pathname === "/api/v1/sandboxes/bx_greenhouse/metrics",
        ).length;

      const measured = metrics();
      yield* Fiber.interrupt(dashboard);
      yield* TestClock.adjust(Duration.minutes(23.5 * 60));
      const deletedAt = "2026-12-05T09:30:24.000Z";
      boat.remove("greenhouse", { deletedAt, dollars: 2.5 });
      yield* boat.open;

      const deleted = yield* boat.until(
        ({ reading }) =>
          reading !== null &&
          DateTime.toEpochMillis(reading.readAt) >= Date.parse("2026-12-06T09:00:20Z"),
      );

      assert.deepEqual(endings(deleted), [["greenhouse", deletedAt]]);
      assert(!deleted.reading?.ended[0]?.estimatedEnd);
      assert.equal(deleted.reading?.ended[0]?.dollarsThisMonth, 2.5);
      assert.equal(metrics(), measured);
      yield* nextReading(boat);
      assert.equal(requests(), before + 1);
    }),
  ),
);

test(
  "a sandbox that is stopping counts as ended until it wakes again",
  testEffect(() =>
    Effect.gen(function* () {
      const boat = yield* setUp();
      yield* openAt("2026-12-05T09:30:00Z", boat);
      const [greenhouse] = boat.sandboxes;
      assert(greenhouse);

      boat.sandboxes[0] = { ...greenhouse, state: "archiving" };
      const stopping = yield* nextReading(boat);
      assert.deepEqual(names(stopping.reading?.awake), ["seedling"]);
      assert.deepEqual(names(stopping.reading?.ended), ["greenhouse"]);

      boat.sandboxes[0] = { ...greenhouse, awakeSince: "2026-12-05T09:30:15Z" };
      const awake = yield* nextReading(boat);
      assert.deepEqual(names(awake.reading?.awake), ["seedling", "greenhouse"]);
      assert.deepEqual(names(awake.reading?.ended), []);
    }),
  ),
);

test(
  "a deleted sandbox leaves the list a day after it ended",
  testEffect(() =>
    Effect.gen(function* () {
      const boat = yield* setUp();
      yield* openAt("2026-12-05T09:30:00Z", boat);

      boat.remove("greenhouse", { deletedAt: "2026-12-04T09:30:15.000Z" });
      assert.deepEqual(names((yield* nextReading(boat)).reading?.ended), ["greenhouse"]);
      assert.deepEqual(names((yield* nextReading(boat)).reading?.ended), []);
    }),
  ),
);

test(
  "a sandbox that ended yesterday before the billing month started has no cost this month",
  testEffect(() =>
    Effect.gen(function* () {
      const boat = yield* setUp();
      boat.sandboxes.push({ name: "november", stoppedAt: "2026-11-30T23:59:00Z", dollars: 2 });
      yield* openAt("2026-12-01T00:10:00Z", boat);
      const { reading } = yield* boat.current;
      const november = reading?.ended.find(({ name }) => name === "november");
      assert.equal(november?.dollarsThisMonth, null);
    }),
  ),
);

test(
  "a zero billing multiplier leaves runtime unknown and the other readings usable",
  testEffect(() =>
    Effect.gen(function* () {
      const boat = yield* setUp();
      boat.sandboxes.push({
        name: "archived",
        stoppedAt: "2026-12-05T08:10:00Z",
        seconds: 8,
        multiplier: 0,
      });
      yield* openAt("2026-12-05T09:30:00Z", boat);
      const { reading } = yield* boat.current;
      assert.equal(reading?.ended[0]?.lifetime, null);
      assert.equal(reading?.awake.length, 2);
    }),
  ),
);

test(
  "an estimated stop before midnight keeps only costs Boat reports for the new month",
  testEffect(() =>
    Effect.gen(function* () {
      const boat = yield* setUp();
      boat.sandboxes.splice(
        0,
        boat.sandboxes.length,
        { name: "stopping", awakeSince: "2026-11-30T21:00:00Z", dollars: 2 },
        { name: "waiting", awakeSince: "2026-11-30T21:00:00Z", dollars: 3 },
      );
      yield* openAt("2026-11-30T23:59:45Z", boat);
      boat.sandboxes[1] = { name: "waiting", state: "archiving", dollars: 3 };
      yield* nextReading(boat);
      boat.sandboxes[0] = { name: "stopping", state: "archiving", dollars: 0.01 };

      for (let index = 0; index < 2; index++) {
        const { reading } = yield* nextReading(boat);
        assert.deepEqual(
          reading?.ended.map(({ name, estimatedEnd, dollarsThisMonth }) => [
            name,
            estimatedEnd,
            dollarsThisMonth,
          ]),
          [
            ["stopping", true, 0.01],
            ["waiting", true, null],
          ],
        );
      }
    }),
  ),
);
