import { Deferred, Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { assert, test } from "ubqtest";

import { makeOwnerClient, OwnerClient } from "#/rpc/OwnerClient.ts";
import { InvalidSelection } from "@fleetfrog/protocol/dashboard/clientRpcs";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { makeQueue } from "./watchFrame.ts";

test(
  "a linked page waits for the first save to connect while the dashboard can still refresh",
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
      const { port1, port2 } = new MessageChannel();

      const save = yield* queue
        .receive({
          page: { revision: 0, port: port1 },
          change: { _tag: "Set", key: "step", value: "99" },
        })
        .pipe(
          Effect.provideService(OwnerClient, client),
          Effect.catchTag("InvalidSelection", () => Effect.succeed("Full")),
          Effect.forkChild({ startImmediately: true }),
        );

      const open = yield* queue
        .receive({ page: { revision: 0, port: port2 }, change: { _tag: "Open" } })
        .pipe(Effect.forkChild({ startImmediately: true }));

      const refresh = yield* client.idle.pipe(Effect.forkChild({ startImmediately: true }));
      yield* TestClock.adjust("1 second");
      const ready = refresh.pollUnsafe();
      const early = open.pollUnsafe();
      const leaving = new Event("beforeunload", { cancelable: true });
      events.dispatchEvent(leaving);
      yield* Deferred.succeed(connecting, undefined);
      assert.equal(yield* Fiber.join(save), "Full");
      assert.equal(yield* Fiber.join(open), "Opened");
      port1.close();
      port2.close();
      assert(ready);
      assert.equal(early, undefined);
      assert.equal(leaving.defaultPrevented, true);
    }),
  ),
);
