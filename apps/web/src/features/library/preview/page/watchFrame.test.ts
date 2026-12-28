import { Deferred, Effect, Fiber } from "effect";
import { TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { makeOwnerClient, OwnerClient } from "#/rpc/OwnerClient.ts";
import { InvalidSelection } from "@fleetfrog/protocol/dashboard/clientRpcs";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { makeQueue } from "./watchFrame.ts";

test(
  "a linked page waits for writes even while the dashboard connects",
  testEffect(() =>
    Effect.gen(function* () {
      const connecting = yield* Deferred.make<void>();

      const client = yield* makeOwnerClient(() =>
        Deferred.await(connecting).pipe(
          Effect.as({
            request: () => Effect.fail(new InvalidSelection()),
            save: () => Effect.never,
            arrange: () => Effect.never,
          }),
        ),
      );

      const events = new EventTarget();
      const queue = makeQueue("person/page", { owner: "person", item: "page" }, events);

      const save = yield* queue.receive({ _tag: "Set", key: "step", value: "99" }, undefined).pipe(
        Effect.provideService(OwnerClient, client),
        Effect.catchTag("InvalidSelection", () => Effect.succeed("Full")),
        Effect.forkChild({ startImmediately: true }),
      );

      const open = yield* queue
        .receive({ _tag: "Open", started: 0 }, undefined)
        .pipe(Effect.forkChild({ startImmediately: true }));

      yield* TestHost.settle;
      const early = open.pollUnsafe();
      const leaving = new Event("beforeunload", { cancelable: true });
      events.dispatchEvent(leaving);
      yield* Deferred.succeed(connecting, undefined);
      assert.equal(yield* Fiber.join(save), "Full");
      assert.equal(yield* Fiber.join(open), "Saved");
      assert.equal(early, undefined);
      assert.equal(leaving.defaultPrevented, true);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);
