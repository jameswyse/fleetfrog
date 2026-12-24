import { Deferred, Effect, Fiber, Stream, SubscriptionRef } from "effect";
import { TestClock } from "effect/testing";
import { assert, test } from "ubqtest";

import { testEffect } from "@fleetfrog/testing/effectTest";

import { DashboardPresence } from "./dashboardPresence.ts";

const watching = DashboardPresence.use(({ watchers }) => SubscriptionRef.get(watchers));

test(
  "a dashboard counts for as long as it answers, and stops as soon as it leaves",
  testEffect(() =>
    Effect.gen(function* () {
      const { watch } = yield* DashboardPresence;
      const page = yield* Effect.forkChild(Stream.runDrain(watch));

      yield* TestClock.adjust("1 hour");
      assert.equal(yield* watching, 1);

      yield* Fiber.interrupt(page);
      assert.equal(yield* watching, 0);
    }).pipe(Effect.provide(DashboardPresence.layer)),
  ),
);

test(
  "a laptop that goes to sleep stops counting within a minute, then is told to come back",
  testEffect(() =>
    Effect.gen(function* () {
      const { watch } = yield* DashboardPresence;
      const asleep = yield* Deferred.make<void>();
      const awake = yield* Deferred.make<void>();

      const page = yield* watch.pipe(
        Stream.runForEach(() =>
          Deferred.succeed(asleep, undefined).pipe(Effect.andThen(Deferred.await(awake))),
        ),
        Effect.forkChild,
      );

      yield* Deferred.await(asleep);
      assert.equal(yield* watching, 1);

      yield* TestClock.adjust("1 minute");
      assert.equal(yield* watching, 0);

      yield* Deferred.succeed(awake, undefined);
      yield* Fiber.join(page);
    }).pipe(Effect.provide(DashboardPresence.layer)),
  ),
);
