import { Deferred, Effect, Fiber, MutableRef, Queue } from "effect";
import { TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { Conflict } from "@fleetfrog/protocol/dashboard/clientRpcs";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { LateFailureListener, type LateFailure } from "./lateFailures.ts";
import { makeOwnerClient } from "./OwnerClient.ts";

const reportsAfterLeaving = Effect.fnUntraced(function* (whenLate: "report" | "ignore") {
  const reports = yield* Queue.unbounded<LateFailure>();
  const answer = yield* Deferred.make<never, Conflict>();

  const listener = MutableRef.make({
    page: () => "/projects",
    report: (failure: LateFailure) => Effect.asVoid(Queue.offer(reports, failure)),
  });

  const owner = yield* makeOwnerClient(() =>
    Effect.succeed({
      request: () => Effect.never,
      save: () => Deferred.await(answer),
      arrange: () => Deferred.await(answer),
    }),
  );

  const saving = yield* owner
    .write("tester", (client) => client.arrange({ _tag: "ArrangeGroups", groupIds: [] }), {
      whenLate,
    })
    .pipe(
      Effect.provideService(LateFailureListener, listener),
      Effect.forkChild({ startImmediately: true }),
    );

  yield* Fiber.interrupt(saving);
  yield* Deferred.fail(answer, new Conflict());
  yield* TestHost.settle;

  return yield* Queue.clear(reports);
});

test(
  "a conflict that arrives after its page closes is reported as refused, unless nobody would miss it",
  testEffect(() =>
    Effect.gen(function* () {
      assert.deepEqual(yield* reportsAfterLeaving("report"), [
        {
          task: null,
          page: "/projects",
          problem: { _tag: "Refused", reason: "It was changed or removed in the meantime." },
        },
      ]);
      assert.deepEqual(yield* reportsAfterLeaving("ignore"), []);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);
