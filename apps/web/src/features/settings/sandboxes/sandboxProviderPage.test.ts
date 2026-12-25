import { Effect, Exit, Layer, Queue, Stream } from "effect";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { Hub, LiveFleet } from "#/rpc/Hub.ts";
import { testDashboard } from "#/rpc/testDashboard.ts";
import { SandboxKeyRejected } from "@fleetfrog/protocol/dashboard/rpcs";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { BoatPage } from "./BoatPage.ts";
import { ExeDevPage } from "./ExeDevPage.ts";

import type { SandboxProvider } from "@fleetfrog/protocol/domain/sandbox";

const connectedTo = (provider: SandboxProvider) => ({
  connected: [{ provider, reading: null, failure: null }],
  before: null,
});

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

      yield* write({ ...answer, values: [{ connected: [], before: null }] });
      yield* play.expect(button("Connect")).toExist();
      assert(!play.root.query(button("Replace key")));

      yield* write({ ...answer, values: [connectedTo("boat")] });
      yield* play.click(button("Replace key"));
      yield* play.expect(dialog).toExist();

      yield* play.click(button("Close"));
      yield* play.expect(dialog).toBeAbsent();
      yield* play.expect(button("Replace key")).toBeFocused();

      yield* play.click(button("Replace key"));
      yield* write({ ...answer, values: [{ connected: [], before: null }] });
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
        values: [connectedTo("boat")],
      });

      const dialog = HtmlLocator.role("dialog", { name: "Replace the Boat key" });
      yield* play.click(button("Replace key"));
      yield* play.fire(Locator.attr("novalidate"), "submit", {
        fields: { key: "boat_new" },
        entries: [],
      });

      const { id: requestId, payload } = yield* Queue.take(requests);
      assert.deepEqual<unknown>(payload, { provider: "boat", key: "boat_new" });
      yield* play.expect(button("Close")).toBeAbsent();

      yield* write({
        _tag: "Exit",
        clientId: 0,
        requestId,
        exit: Exit.fail(new SandboxKeyRejected({ message: "Boat refused this key." })),
      });

      yield* play.expect(Locator.text("Boat refused this key.")).toExist();
      yield* play.click(button("Close"));
      yield* play.expect(dialog).toBeAbsent();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "exe.dev asks for a token while only Boat is connected, and offers the command that makes one",
  testEffect(() =>
    Effect.gen(function* () {
      const { requests, hub, write } = yield* testDashboard;

      const play = yield* HtmlPlay.make(ExeDevPage, {}).pipe(
        Effect.provide([Layer.mock(Hub, hub), LiveFleet.toLayer(() => Stream.never)]),
      );

      const { id: watching } = yield* Queue.take(requests);
      const answer = { _tag: "Chunk" as const, clientId: 0, requestId: watching };

      yield* write({ ...answer, values: [connectedTo("boat")] });
      yield* play.expect(button("Connect")).toExist();
      yield* play.expect(button("Copy command")).toExist();
      yield* play.expect(button("Disconnect")).toBeAbsent();

      yield* play.fire(Locator.attr("novalidate"), "submit", {
        fields: { token: "boat_new" },
        entries: [],
      });
      yield* play.expect(Locator.text("Enter an exe.dev API token.")).toExist();

      yield* play.fire(Locator.attr("novalidate"), "submit", {
        fields: { token: "exe1.new" },
        entries: [],
      });
      const { payload } = yield* Queue.take(requests);
      assert.deepEqual<unknown>(payload, { provider: "exeDev", key: "exe1.new" });

      yield* write({ ...answer, values: [connectedTo("exeDev")] });
      yield* play.expect(button("Replace token")).toExist();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);
