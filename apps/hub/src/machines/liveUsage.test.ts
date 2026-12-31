import { Deferred, Effect, Fiber, Option, Stream, SubscriptionRef } from "effect";
import { TestClock } from "effect/testing";
import { assert, test } from "ubqtest";

import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { LiveUsage } from "./liveUsage.ts";

import type { LiveReading } from "@fleetfrog/protocol/domain/liveReadings";
import type { LiveUsage as Usage } from "@fleetfrog/protocol/domain/machine";

const orchard = MachineId.make("aaaaaaaa-0000-4000-8000-000000000001");
const pond = MachineId.make("aaaaaaaa-0000-4000-8000-000000000002");

const usage = (cpuUsedShare: number): Usage => ({
  cpuUsedShare,
  memoryUsedBytes: 8_000_000_000,
  loadAverage: [1, 1, 1],
});

const report = (machineId: MachineId, cpuUsedShare: number) =>
  LiveUsage.use((live) => live.record({ machineId, usage: usage(cpuUsedShare) }));

const follow = Effect.gen(function* () {
  const live = yield* LiveUsage;
  const received: Array<LiveReading> = [];

  const page = yield* live.watch.pipe(
    Stream.runForEach(({ changed }) => Effect.sync(() => received.push(...changed))),
    Effect.forkChild,
  );

  yield* TestClock.adjust("1 second");

  return {
    page,
    next: TestClock.adjust("1 second").pipe(
      Effect.map(() =>
        received
          .splice(0)
          .map(({ machineId: id, usage: { cpuUsedShare }, stopped }) => [
            id,
            cpuUsedShare,
            stopped,
          ]),
      ),
    ),
  };
});

test(
  "a page receives every machine's readings, and again only when a figure it shows has changed",
  testEffect(() =>
    Effect.gen(function* () {
      const fleet = yield* follow;

      yield* report(orchard, 0.301);
      yield* report(pond, 0.5);
      assert.deepEqual(yield* fleet.next, [
        [orchard, 0.3, false],
        [pond, 0.5, false],
      ]);

      yield* report(orchard, 0.304);
      yield* report(pond, 0.52);
      assert.deepEqual(yield* fleet.next, [[pond, 0.52, false]]);
    }).pipe(Effect.provide(LiveUsage.layer)),
  ),
);

test(
  "a machine that goes quiet is marked as stopped until it reports again",
  testEffect(() =>
    Effect.gen(function* () {
      const fleet = yield* follow;

      yield* report(orchard, 0.3);
      assert.deepEqual(yield* fleet.next, [[orchard, 0.3, false]]);

      yield* TestClock.adjust("9 seconds");
      assert.deepEqual(yield* fleet.next, [[orchard, 0.3, true]]);

      yield* report(orchard, 0.3);
      assert.deepEqual(yield* fleet.next, [[orchard, 0.3, false]]);
    }).pipe(Effect.provide(LiveUsage.layer)),
  ),
);

test(
  "machines are watched only while a page shows them, and old readings never come back",
  testEffect(() =>
    Effect.gen(function* () {
      const live = yield* LiveUsage;
      const first = yield* follow;

      yield* report(orchard, 0.3);
      yield* Fiber.interrupt(first.page);
      yield* TestClock.adjust("5 seconds");
      assert.equal(yield* SubscriptionRef.get(live.watchers), 1);

      yield* TestClock.adjust("5 seconds");
      assert.equal(yield* SubscriptionRef.get(live.watchers), 0);

      yield* report(orchard, 0.9);
      const second = yield* follow;
      assert.deepEqual(yield* second.next, []);
    }).pipe(Effect.provide(LiveUsage.layer)),
  ),
);

test(
  "a laptop that goes to sleep on the page stops its machines within a minute",
  testEffect(() =>
    Effect.gen(function* () {
      const live = yield* LiveUsage;
      const asleep = yield* Deferred.make<void>();

      yield* live.watch.pipe(
        Stream.runForEach(() =>
          Deferred.succeed(asleep, undefined).pipe(Effect.andThen(Effect.never)),
        ),
        Effect.forkChild,
      );

      yield* Deferred.await(asleep);
      yield* TestClock.adjust("1 minute");
      assert.equal(yield* SubscriptionRef.get(live.watchers), 0);
    }).pipe(Effect.provide(LiveUsage.layer)),
  ),
);

test(
  "a nearly full machine shows how much memory is free to the megabyte",
  testEffect(() =>
    Effect.gen(function* () {
      const live = yield* LiveUsage;
      const totalBytes = 128 * 1024 ** 3;
      const free: Array<number> = [];

      yield* live.watch.pipe(
        Stream.flatMap(({ changed }) => Stream.fromIterable(changed)),
        Stream.runForEach((reading) =>
          Effect.sync(() =>
            free.push((totalBytes - (reading.usage.memoryUsedBytes ?? 0)) / 1024 ** 2),
          ),
        ),
        Effect.forkChild,
      );
      yield* TestClock.adjust("1 second");

      for (const freeMegabytes of [150, 100, 100.2]) {
        yield* live.record({
          machineId: orchard,
          usage: { ...usage(0.3), memoryUsedBytes: totalBytes - freeMegabytes * 1024 ** 2 },
        });
        yield* TestClock.adjust("1 second");
      }

      assert.deepEqual(free, [150, 100]);
    }).pipe(Effect.provide(LiveUsage.layer)),
  ),
);

test(
  "live readings keep fractional degrees for Fahrenheit and finite network speeds",
  testEffect(() =>
    Effect.gen(function* () {
      const live = yield* LiveUsage;

      const page = yield* live.watch.pipe(
        Stream.filter(({ changed }) => changed.length > 0),
        Stream.runHead,
        Effect.forkChild,
      );

      yield* TestClock.adjust("1 second");

      yield* live.record({
        machineId: orchard,
        usage: {
          ...usage(0.5),
          cpuCelsius: 51.6,
          gpuUsedShare: 0,
          networkSpeed: { receivedBytesPerSecond: Number.MAX_VALUE, sentBytesPerSecond: 1234 },
        },
      });

      yield* TestClock.adjust("1 second");
      const readings = Option.getOrThrow(yield* Fiber.join(page));
      const speed = readings.changed[0]?.usage.networkSpeed;

      assert.equal(readings.changed[0]?.usage.cpuCelsius, 51.6);
      assert.equal(readings.changed[0]?.usage.gpuUsedShare, 0);
      assert(speed && Number.isFinite(speed.receivedBytesPerSecond));
      assert.equal(speed.sentBytesPerSecond, 1230);
    }).pipe(Effect.provide(LiveUsage.layer)),
  ),
);

test(
  "an unchanged live feed sends an empty heartbeat after fifteen seconds",
  testEffect(() =>
    Effect.gen(function* () {
      const live = yield* LiveUsage;
      const received = yield* live.watch.pipe(Stream.take(2), Stream.runCollect, Effect.forkChild);

      yield* TestClock.adjust("15 seconds");
      const batches = yield* Fiber.join(received);
      assert.deepEqual(
        batches.map(({ at, changed }) => [at.epochMilliseconds, changed]),
        [
          [0, []],
          [15000, []],
        ],
      );
    }).pipe(Effect.provide(LiveUsage.layer)),
  ),
);
