import { Effect, Exit, Layer, Queue, Stream } from "effect";
import { HtmlLocator } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { Hub, LiveFleet } from "#/rpc/Hub.ts";
import { testDashboard } from "#/rpc/testDashboard.ts";
import { playWithToasts } from "#/ui/testToasts.ts";
import { TailscaleNodeId } from "@fleetfrog/protocol/domain/tailscale";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { at, fleet, machine, tailscaleDevice } from "../../fleet/testFleet.ts";
import { TailscalePage } from "./TailscalePage.ts";

import type { Fleet } from "@fleetfrog/protocol/domain/fleet";
import type { TailscaleDevice, TailscaleStatus } from "@fleetfrog/protocol/domain/tailscale";

const button = (name: string) => HtmlLocator.role("button", { name });

const shed: TailscaleDevice = {
  ...tailscaleDevice,
  nodeId: TailscaleNodeId.make("nshedCNTRL"),
  name: "shed.tail1234.ts.net",
};

const status: TailscaleStatus = {
  readAt: at,
  failure: null,
  unpaired: [shed, tailscaleDevice],
  ignored: [],
};

const open = Effect.fnUntraced(function* (shown: Fleet) {
  const dashboard = yield* testDashboard;

  const live = LiveFleet.toLayer(() =>
    Stream.concat(
      Stream.succeed({ status: "Live" as const, snapshot: { fleet: shown, receivedAt: at } }),
      Stream.never,
    ),
  );

  const play = yield* playWithToasts((h) => TailscalePage(h, { props: {} })).pipe(
    Effect.provide([Layer.mock(Hub, dashboard.hub), live]),
  );

  const { id: requestId } = yield* Queue.take(dashboard.requests);

  const show = (value: TailscaleStatus | null) =>
    dashboard.write({ _tag: "Chunk", clientId: 0, requestId, values: [value] });

  return { ...dashboard, play, show };
});

test(
  "only an OAuth client secret is sent to the hub, not an API access token",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, requests, show } = yield* open(fleet);
      yield* show(null);
      yield* play.expect(button("Connect")).toExist();

      const submit = (secret: string) =>
        play.fire(Locator.attr("novalidate"), "submit", {
          fields: { "client-secret": secret },
          entries: [],
        });

      yield* submit("tskey-api-kSeed1CNTRL-seed");
      yield* play.expect(Locator.text("Enter an OAuth client secret.")).toExist();

      yield* submit(" tskey-client-kSeed1CNTRL-seed ");
      const { tag, payload } = yield* Queue.take(requests);
      assert.deepEqual<unknown>(
        [tag, payload],
        ["ConnectTailscale", { clientSecret: "tskey-client-kSeed1CNTRL-seed" }],
      );
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "an unpaired device can be added or ignored, and says when it may already be in Fleet",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, requests, show, write } = yield* open({ ...fleet, machines: [machine] });
      yield* show(status);

      yield* play.expect(Locator.text("already be in Fleet as studio")).toHaveCount(1);
      const add = play.root.get(HtmlLocator.role("link", { name: "Add shed" }));
      assert.equal(add.attrs?.href, "/fleet/pair");

      yield* play.click(button("Ignore shed"));
      const { id: requestId, tag, payload } = yield* Queue.take(requests);
      assert.deepEqual<unknown>(
        [tag, payload],
        ["ChangeIgnoredTailscaleDevices", { nodeId: "nshedCNTRL", ignored: true }],
      );

      yield* show({ ...status, unpaired: [tailscaleDevice], ignored: [shed] });
      yield* write({ _tag: "Exit", clientId: 0, requestId, exit: Exit.void });
      yield* play.expect(Locator.text("Ignored (1)")).toExist();
      yield* play.expect(HtmlLocator.role("heading", { name: "Tailscale" })).toBeFocused();
      yield* play.expect(button("Ignore shed")).toBeAbsent();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);
