import { DateTime, Effect, Layer, Queue, Stream, SubscriptionRef } from "effect";
import { HtmlLocator } from "effect/ui/html/testing";
import { TestHost } from "effect/ui/testing";
import { assert } from "ubqtest";

import { Hub, LiveFleet, LiveRuns, type HubState } from "#/rpc/Hub.ts";
import { testDashboard } from "#/rpc/testDashboard.ts";
import { BatchId } from "@fleetfrog/protocol/domain/activity";

import type { Fleet } from "@fleetfrog/protocol/domain/fleet";

export const batchId = BatchId.make("aaaaaaaa-0000-4000-8000-000000000077");
export const button = (name: string) => HtmlLocator.role("button", { name });

export const connectedHub = Effect.gen(function* () {
  const { hub, requests, write } = yield* testDashboard;

  return { layer: Layer.mock(Hub, hub), next: Queue.take(requests), write };
});

export const live = (fleet: Fleet): HubState => ({
  status: "Live",
  snapshot: { fleet, receivedAt: DateTime.makeUnsafe(0) },
});

export const noRuns = { active: [], activeBatches: [], latest: [] };

export const connectedFleet = Effect.fnUntraced(function* (initial: Fleet) {
  const { layer, next, write } = yield* connectedHub;
  const hub = yield* SubscriptionRef.make(live(initial));

  const context = yield* Layer.build(
    Layer.mergeAll(
      layer,
      TestHost.layer(),
      LiveFleet.toLayer(() => SubscriptionRef.changes(hub)),
      LiveRuns.toLayer(() => Stream.make(noRuns)),
    ),
  );

  return { context, next, write, update: (value: Fleet) => SubscriptionRef.set(hub, live(value)) };
});

export const pressEscape = Effect.gen(function* () {
  const { host } = yield* TestHost.TestHost;
  const dialog = host.mounts().find(({ mount }) => mount.name === "TrackDialog");
  assert(dialog);
  dialog.answer({ _tag: "PressedEscape" });
  yield* TestHost.settle;
});
