import { Effect, Layer, Queue } from "effect";
import { Query } from "effect/ui";
import { assert, test } from "ubqtest";

import { testEffect } from "@fleetfrog/testing/effectTest";

import { Hub } from "./Hub.ts";
import { reportPresence } from "./reportPresence.ts";
import { testDashboard } from "./testDashboard.ts";

test(
  "the hub hears that someone is looking only while the page is visible",
  testEffect(() =>
    Effect.gen(function* () {
      const { hub, requests, interrupts } = yield* testDashboard;
      const visibility = Query.makeSignal(false);

      yield* Layer.build(
        reportPresence.pipe(
          Layer.provide([
            Layer.mock(Hub, { watch: hub.watch }),
            Layer.succeed(Query.Visibility, visibility),
          ]),
        ),
      );

      visibility.set(true);
      const looking = yield* Queue.take(requests);
      assert.equal(looking.tag, "StayPresent");

      visibility.set(false);
      assert.equal(yield* Queue.take(interrupts), looking.id);
      assert.equal(yield* Queue.size(requests), 0);

      visibility.set(true);
      assert.equal((yield* Queue.take(requests)).tag, "StayPresent");
    }),
  ),
);
