import { AsyncResult } from "effect/reactivity";

import { LiveRuns } from "#/rpc/Hub.ts";
import { CurrentSession } from "#/rpc/SessionService.ts";

import type { RunsSnapshot } from "@fleetfrog/protocol/domain/activity";

export const panelQueries = {
  session: { query: CurrentSession, args: () => ({}) },
  runs: { query: LiveRuns, args: () => ({}) },
};

export function runsOf(result: AsyncResult.AsyncResult<RunsSnapshot>): RunsSnapshot {
  return AsyncResult.isSuccess(result)
    ? result.value
    : { active: [], latest: [], activeBatches: [] };
}
