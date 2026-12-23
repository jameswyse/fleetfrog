import { Deferred, Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { assert, test } from "ubqtest";

import { testEffect } from "@fleetfrog/testing/effectTest";

import { boundedFileCalls } from "./boundedFileCalls.ts";

test(
  "a disk that stops answering fails quickly, still closes open files, and works again once it answers",
  testEffect(() =>
    Effect.gen(function* () {
      const { attempt, finish } = yield* boundedFileCalls;
      const answer = yield* Deferred.make<string>();
      const closed: string[] = [];
      const run = Effect.runPromiseWith(yield* Effect.context());

      const hung = yield* attempt(() => run(Deferred.await(answer)), {
        discard: async (late) => {
          closed.push(late);
        },
      }).pipe(Effect.flip, Effect.forkChild({ startImmediately: true }));

      yield* TestClock.adjust("20 seconds");
      assert.equal((yield* Fiber.join(hung))._tag, "FileCallStalled");
      assert.equal(
        (yield* Effect.flip(attempt(() => Promise.resolve("ready"))))._tag,
        "FileCallStalled",
      );

      yield* finish(async () => {
        closed.push("already open");
      });
      yield* Deferred.succeed(answer, "handle");
      yield* Effect.yieldNow.pipe(Effect.repeat({ until: () => closed.length > 1 }));
      assert.deepEqual(closed.toSorted(), ["already open", "handle"]);
      assert.equal(yield* attempt(() => Promise.resolve("ready")), "ready");
    }),
  ),
);
