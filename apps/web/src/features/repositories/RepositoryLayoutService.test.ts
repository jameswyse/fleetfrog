import { Effect, Exit, Fiber, Option, Queue, Stream, SubscriptionRef } from "effect";
import { assert, test } from "ubqtest";

import { admin } from "#/rpc/testDashboard.ts";
import { RepositoryLayoutChanged } from "@fleetfrog/protocol/dashboard/rpcs";
import { defaultPreferences } from "@fleetfrog/protocol/domain/preferences";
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

for (const conflicts of [0, 4]) {
  test(
    `a save that ends after someone else signs in leaves their layout alone and isn't tried again after ${conflicts} conflicts`,
    testEffect(() =>
      Effect.gen(function* () {
        const { service, requests, write, session } = yield* testLayoutDashboard();
        const mine = { ...defaultRepositoryLayout, sort: "updated" as const };
        const theirs = { ...defaultRepositoryLayout, sort: "attention" as const };

        const refuseNextSave = (revision: number) =>
          Effect.flatMap(Queue.take(requests), ({ id }) =>
            write({
              _tag: "Exit",
              clientId: 0,
              requestId: id,
              exit: Exit.fail(new RepositoryLayoutChanged({ current: { revision, layout: mine } })),
            }),
          );

        const saving = yield* service
          .change((layout) => ({ ...layout, groupByOwner: true }))
          .pipe(Effect.flip, Effect.forkChild);

        for (let revision = 1; revision <= conflicts; revision++) {
          yield* refuseNextSave(revision);
        }

        yield* Queue.peek(requests);
        yield* SubscriptionRef.set(session, {
          _tag: "SignedIn",
          user: admin,
          methods: { passwords: true, provider: null, tailscale: null },
          preferences: defaultPreferences,
          repositoryLayout: { layout: theirs, revision: 1 },
        });

        const shown = yield* service.changes.pipe(
          Stream.filter(({ sort }) => sort === "attention"),
          Stream.runHead,
        );

        assert.deepEqual(Option.getOrNull(shown), theirs);
        yield* refuseNextSave(9);

        assert.match(yield* Fiber.join(saving), { _tag: "WriteRejected", reason: "ViewerChanged" });
        assert.deepEqual(yield* service.current, theirs);
        assert.equal(yield* Queue.size(requests), 0);
      }),
    ),
  );
}
