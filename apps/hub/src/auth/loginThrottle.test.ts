import { Duration, Effect, Option } from "effect";
import { TestClock } from "effect/testing";
import { assert, test } from "ubqtest";

import { testEffect } from "@fleetfrog/testing/effectTest";

import { LoginThrottle } from "./loginThrottle.ts";

import type { Attempt } from "./loginThrottle.ts";

const fail = (attempt: Attempt, times: number) =>
  LoginThrottle.use((throttle) =>
    Effect.forEach(Array.from({ length: times }), () => throttle.reserve(attempt)).pipe(
      Effect.map((waits) => waits.filter(Option.isNone).length),
    ),
  );

const ada = { email: "ada@example.com", address: "10.0.0.1" };

test(
  "lets five attempts at an email through, then makes each wait longer",
  testEffect(() =>
    Effect.gen(function* () {
      const throttle = yield* LoginThrottle;

      assert.equal(yield* fail(ada, 8), 5);
      assert.deepEqual(
        yield* throttle.reserve({ ...ada, address: "10.0.0.2" }),
        Option.some(Duration.seconds(30)),
      );

      yield* TestClock.adjust(Duration.seconds(30));
      assert.equal(yield* fail(ada, 2), 1);
      assert.deepEqual(yield* throttle.reserve(ada), Option.some(Duration.seconds(60)));
      assert.deepEqual(yield* throttle.reserve({ ...ada, email: "bo@example.com" }), Option.none());
    }).pipe(Effect.provide(LoginThrottle.layer)),
  ),
);

test(
  "slows one address trying many emails",
  testEffect(() =>
    Effect.gen(function* () {
      const throttle = yield* LoginThrottle;

      for (let i = 0; i < 20; i++) {
        yield* throttle.reserve({ email: `guess${i}@example.com`, address: "10.0.0.9" });
      }

      assert.deepEqual(
        yield* throttle.reserve({ email: "cy@example.com", address: "10.0.0.9" }),
        Option.some(Duration.seconds(30)),
      );
      assert.deepEqual(yield* throttle.reserve(ada), Option.none());
    }).pipe(Effect.provide(LoginThrottle.layer)),
  ),
);

test(
  "doesn't count successful sign-ins against a shared address",
  testEffect(() =>
    Effect.gen(function* () {
      const throttle = yield* LoginThrottle;

      for (let i = 0; i < 30; i++) {
        const attempt = { email: `person${i}@example.com`, address: "10.0.0.9" };

        assert.deepEqual(yield* throttle.reserve(attempt), Option.none());
        yield* throttle.succeeded(attempt);
      }
    }).pipe(Effect.provide(LoginThrottle.layer)),
  ),
);

test(
  "caps the wait at 15 minutes, clears it on success and forgets old failures",
  testEffect(() =>
    Effect.gen(function* () {
      const throttle = yield* LoginThrottle;

      for (let i = 0; i < 12; i++) {
        yield* TestClock.adjust(Duration.minutes(i === 0 ? 0 : 15));
        yield* fail(ada, 1);
      }

      assert.deepEqual(yield* throttle.reserve(ada), Option.some(Duration.minutes(15)));

      yield* TestClock.adjust(Duration.minutes(16));
      assert.equal(yield* fail(ada, 5), 1);

      yield* throttle.succeeded(ada);
      assert.deepEqual(yield* throttle.reserve(ada), Option.none());

      const bo = { email: "bo@example.com", address: null };

      yield* fail(bo, 4);
      yield* TestClock.adjust(Duration.minutes(31));
      assert.equal(yield* fail(bo, 5), 5);
    }).pipe(Effect.provide(LoginThrottle.layer)),
  ),
);
