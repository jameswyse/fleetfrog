import { Effect, Exit, Layer, Queue, Stream } from "effect";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { Hub, LiveFleet } from "#/rpc/Hub.ts";
import { testDashboard } from "#/rpc/testDashboard.ts";
import { BoatRejected } from "@fleetfrog/protocol/dashboard/rpcs";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { BoatPage } from "./BoatPage.ts";

const button = (name: string) => HtmlLocator.role("button", { name });

test(
  "a connected Boat asks for a key only after Replace key",
  testEffect(() =>
    Effect.gen(function* () {
      const { requests, hub, write } = yield* testDashboard;

      const play = yield* HtmlPlay.make(BoatPage, {}).pipe(
        Effect.provide([Layer.mock(Hub, hub), LiveFleet.toLayer(() => Stream.never)]),
      );

      const { id: requestId } = yield* Queue.take(requests);
      const answer = { _tag: "Chunk" as const, clientId: 0, requestId };
      const dialog = HtmlLocator.role("dialog", { name: "Replace the Boat key" });

      yield* write({ ...answer, values: [null] });
      yield* play.expect(button("Connect")).toExist();
      assert(!play.root.query(button("Replace key")));

      yield* write({ ...answer, values: [{ reading: null, failure: null, before: null }] });
      yield* play.click(button("Replace key"));
      yield* play.expect(dialog).toExist();

      yield* play.click(button("Close"));
      yield* play.expect(dialog).toBeAbsent();
      yield* play.expect(button("Replace key")).toBeFocused();

      yield* play.click(button("Replace key"));
      yield* write({ ...answer, values: [null] });
      yield* play.expect(button("Disconnect")).toBeAbsent();
      yield* play.click(button("Close"));
      yield* play.expect(HtmlLocator.role("heading", { name: "Boat" })).toBeFocused();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "replacing the key can't be closed while the hub checks it, then shows why it was refused",
  testEffect(() =>
    Effect.gen(function* () {
      const { requests, hub, write } = yield* testDashboard;

      const play = yield* HtmlPlay.make(BoatPage, {}).pipe(
        Effect.provide([Layer.mock(Hub, hub), LiveFleet.toLayer(() => Stream.never)]),
      );

      const { id: watching } = yield* Queue.take(requests);

      yield* write({
        _tag: "Chunk",
        clientId: 0,
        requestId: watching,
        values: [{ reading: null, failure: null, before: null }],
      });

      const dialog = HtmlLocator.role("dialog", { name: "Replace the Boat key" });
      yield* play.click(button("Replace key"));
      yield* play.fire(Locator.attr("novalidate"), "submit", {
        fields: { key: "boat_new" },
        entries: [],
      });

      const { id: requestId, payload } = yield* Queue.take(requests);
      assert.deepEqual<unknown>(payload, { key: "boat_new" });
      yield* play.expect(button("Close")).toBeAbsent();

      yield* write({
        _tag: "Exit",
        clientId: 0,
        requestId,
        exit: Exit.fail(new BoatRejected({ message: "Boat refused this key." })),
      });

      yield* play.expect(Locator.text("Boat refused this key.")).toExist();
      yield* play.click(button("Close"));
      yield* play.expect(dialog).toBeAbsent();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);
