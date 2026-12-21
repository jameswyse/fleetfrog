import { AsyncResult } from "effect/reactivity";

import { LiveFleet, type HubState } from "#/rpc/Hub.ts";

import type { Html } from "effect/ui/html";

export const settingsFleet = { query: LiveFleet, args: () => ({}) };

export function currentSnapshot(result: AsyncResult.AsyncResult<HubState>) {
  return AsyncResult.isSuccess(result) ? result.value.snapshot : null;
}

export function currentFleet(result: AsyncResult.AsyncResult<HubState>) {
  return currentSnapshot(result)?.fleet ?? null;
}

export function waitingForHub<M>(h: Html.H<M>) {
  return h.p.class("py-16 text-center text-sm text-ink-muted").children("Waiting for the hub…");
}
