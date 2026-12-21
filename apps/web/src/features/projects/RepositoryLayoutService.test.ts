import { Effect, Exit, Fiber, Queue, Stream, SubscriptionRef } from "effect";
import { assert, test } from "ubqtest";

import { RepositoryLayoutChanged } from "@fleetfrog/protocol/dashboard/rpcs";
import { defaultRepositoryLayout } from "@fleetfrog/protocol/domain/repositoryLayout";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { testLayoutDashboard } from "./testLayoutDashboard.ts";

test(
  "a layout edit preserves a newer sort order saved in another tab",
  testEffect(() =>
    Effect.gen(function* () {
      const { service, requests, write } = yield* testLayoutDashboard();

      const saving = yield* service
        .change((layout) => ({ ...layout, groupByOwner: true }))
        .pipe(Effect.forkChild);

      const first = yield* Queue.take(requests);
      const newer = { ...defaultRepositoryLayout, sort: "updated" as const };
      yield* write({
        _tag: "Exit",
        clientId: 0,
        requestId: first.id,
        exit: Exit.fail(new RepositoryLayoutChanged({ current: { revision: 1, layout: newer } })),
      });
      const retry = yield* Queue.take(requests);
      const expected = { ...newer, groupByOwner: true };
      assert.deepEqual(retry.payload, { layout: expected, revision: 1 });
      yield* write({
        _tag: "Exit",
        clientId: 0,
        requestId: retry.id,
        exit: Exit.succeed({ revision: 2 }),
      });
      yield* Fiber.join(saving);
      assert.deepEqual(yield* service.current, expected);
    }),
  ),
);

test(
  "a queued layout save survives navigation and reaches the original hub after the preceding save",
  testEffect(() =>
    Effect.gen(function* () {
      const { service, requests, write, current } = yield* testLayoutDashboard();

      const saving = yield* service
        .change((layout) => ({ ...layout, sort: "updated" }))
        .pipe(Effect.forkChild);

      const first = yield* Queue.take(requests);

      const page = yield* service
        .change((layout) => ({ ...layout, groupByOwner: true }))
        .pipe(Effect.forkChild);

      yield* service.changes.pipe(
        Stream.filter((layout) => layout.groupByOwner),
        Stream.runHead,
      );
      yield* Fiber.interrupt(page);
      assert.equal((yield* service.current).groupByOwner, true);
      yield* SubscriptionRef.set(current, null);

      yield* write({
        _tag: "Exit",
        clientId: 0,
        requestId: first.id,
        exit: Exit.succeed({ revision: 1 }),
      });
      yield* Fiber.join(saving);
      const next = yield* Queue.take(requests);
      assert.deepEqual(next.payload, {
        layout: { ...defaultRepositoryLayout, sort: "updated", groupByOwner: true },
        revision: 1,
      });
      yield* write({
        _tag: "Exit",
        clientId: 0,
        requestId: next.id,
        exit: Exit.succeed({ revision: 2 }),
      });
    }),
  ),
);
