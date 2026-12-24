import { Effect, Logger, Schedule } from "effect";
import { TestClock } from "effect/testing";
import { assert, test } from "ubqtest";

import { testEffect } from "@fleetfrog/testing/effectTest";

import { outliveFailures } from "./repeatInBackground.ts";

test(
  "background work starts again after an unexpected error, and stops with its scope",
  testEffect(() => {
    const logs: string[] = [];
    const logger = Logger.layer([Logger.map(Logger.formatJson, (line) => logs.push(line))]);
    let attempts = 0;

    const work = Effect.sync(() => {
      attempts++;

      if (attempts === 1) {
        throw new TypeError("Not a session:\n    at private-title");
      }
    });

    return Effect.gen(function* () {
      yield* Effect.scoped(
        Effect.gen(function* () {
          yield* outliveFailures(work, "Counting frogs").pipe(
            Effect.repeat(Schedule.spaced("1 day")),
            Effect.forkScoped,
          );

          yield* TestClock.adjust("29 seconds");
          assert.equal(attempts, 1);
          yield* TestClock.adjust("1 second");
          assert.equal(attempts, 2);
        }),
      );

      yield* TestClock.adjust("2 days");
      assert.equal(attempts, 2);

      const log = logs.join("");
      assert(log.includes("Counting frogs failed unexpectedly."));
      assert(log.includes("TypeError"));
      assert(log.includes("repeatInBackground.test.ts"));
      assert(!log.includes("private-title"));
    }).pipe(Effect.provide(logger));
  }),
);
