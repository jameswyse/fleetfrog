import { Effect, Exit, Queue, Scope, Stream, SubscriptionRef } from "effect";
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
      const page = yield* Scope.make();
      const beats = yield* watch.pipe(Scope.provide(page));
      yield* Stream.fromQueue(beats).pipe(Stream.runDrain, Effect.forkIn(page));

      yield* TestClock.adjust("1 hour");
      assert.equal(yield* watching, 1);

      yield* Scope.close(page, Exit.void);
      assert.equal(yield* watching, 0);
    }).pipe(Effect.scoped, Effect.provide(DashboardPresence.layer)),
  ),
);

test(
  "a dashboard that stops answering counts for less than a minute, then is told to come back",
  testEffect(() =>
    Effect.gen(function* () {
      const { watch } = yield* DashboardPresence;
      const beats = yield* watch;
      yield* Queue.take(beats);
      assert.equal(yield* watching, 1);

      yield* TestClock.adjust("1 minute");
      assert.equal(yield* watching, 0);

      yield* Stream.runDrain(Stream.fromQueue(beats));
    }).pipe(Effect.scoped, Effect.provide(DashboardPresence.layer)),
  ),
);
