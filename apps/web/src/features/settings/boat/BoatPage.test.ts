import { Effect, Layer, Queue, Stream } from "effect";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { Hub, LiveFleet } from "#/rpc/Hub.ts";
import { testDashboard } from "#/rpc/testDashboard.ts";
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
