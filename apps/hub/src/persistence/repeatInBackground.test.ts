import { Effect, Logger } from "effect";
import { TestClock } from "effect/testing";
import { assert, test } from "ubqtest";

import { testEffect } from "@fleetfrog/testing/effectTest";

import { repeatInBackground } from "./repeatInBackground.ts";

test(
  "background work starts again after an unexpected error, and stops with its scope",
  testEffect(() => {
    const logs: string[] = [];
    const logger = Logger.layer([Logger.map(Logger.formatJson, (line) => logs.push(line))]);
    let attempts = 0;

    const work = Effect.sync(() => {
      attempts++;

      if (attempts === 1) {
        throw new TypeError("private-title is not a session");
      }
    });

    return Effect.gen(function* () {
      yield* Effect.scoped(
        Effect.gen(function* () {
          yield* repeatInBackground(work, "Counting frogs");
          yield* TestClock.adjust("1 minute");
        }),
      );

      const attemptsWhileRunning = attempts;
      assert(attemptsWhileRunning > 1);

      yield* TestClock.adjust("1 minute");
      assert.equal(attempts, attemptsWhileRunning);

      const log = logs.join("");
      assert(log.includes("Counting frogs failed unexpectedly."));
      assert(log.includes("TypeError"));
      assert(log.includes("repeatInBackground.test.ts"));
      assert(!log.includes("private-title"));
    }).pipe(Effect.provide(logger));
  }),
);
