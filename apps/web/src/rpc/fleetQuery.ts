import { AsyncResult } from "effect/reactivity";

import { LiveFleet, type HubState } from "./Hub.ts";

export const fleetQuery = { query: LiveFleet, args: () => ({}) };

export function currentSnapshot(result: AsyncResult.AsyncResult<HubState>) {
  return AsyncResult.isSuccess(result) ? result.value.snapshot : null;
}

export function currentFleet(result: AsyncResult.AsyncResult<HubState>) {
  return currentSnapshot(result)?.fleet ?? null;
}
