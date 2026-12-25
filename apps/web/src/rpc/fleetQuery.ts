import { AsyncResult } from "effect/reactivity";

import { LiveFleet, type HubState } from "./Hub.ts";

import type { Fleet } from "@fleetfrog/protocol/domain/fleet";

export const fleetQuery = { query: LiveFleet, args: () => ({}) };

export const repositoryQuery = { query: LiveFleet, args: () => ({ repositories: true as const }) };

export const patchFleet = (change: (fleet: Fleet) => Fleet) =>
  LiveFleet.patch({}, (state) =>
    state.snapshot === null
      ? state
      : { ...state, snapshot: { ...state.snapshot, fleet: change(state.snapshot.fleet) } },
  );

export function currentSnapshot(result: AsyncResult.AsyncResult<HubState>) {
  return AsyncResult.isSuccess(result) ? result.value.snapshot : null;
}

export function currentFleet(result: AsyncResult.AsyncResult<HubState>) {
  return currentSnapshot(result)?.fleet ?? null;
}
