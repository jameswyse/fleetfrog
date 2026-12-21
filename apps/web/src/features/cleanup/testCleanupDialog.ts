import { Effect, Layer, Queue } from "effect";
import { HtmlLocator } from "effect/ui/html/testing";
import { TestHost } from "effect/ui/testing";
import { assert } from "ubqtest";

import { Hub } from "#/rpc/Hub.ts";
import { testDashboard } from "#/rpc/testDashboard.ts";
import { BatchId } from "@fleetfrog/protocol/domain/activity";

export const batchId = BatchId.make("aaaaaaaa-0000-4000-8000-000000000077");
export const button = (name: string) => HtmlLocator.role("button", { name });

export const connectedHub = Effect.gen(function* () {
  const { hub, requests, write } = yield* testDashboard;

  return { layer: Layer.mock(Hub, hub), next: Queue.take(requests), write };
});

export const pressEscape = Effect.gen(function* () {
  const { host } = yield* TestHost.TestHost;
  const dialog = host.mounts().find(({ mount }) => mount.name === "TrackDialog");
  assert(dialog);
  dialog.answer({ _tag: "PressedEscape" });
  yield* TestHost.settle;
});
