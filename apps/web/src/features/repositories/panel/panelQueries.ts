import { AsyncResult } from "effect/reactivity";

import { LiveRuns } from "#/rpc/Hub.ts";
import { CurrentSession, type SessionState } from "#/rpc/SessionService.ts";
import { actionTiers, type ActionKind } from "@fleetfrog/protocol/domain/action";
import { mayRun } from "@fleetfrog/protocol/domain/user";

import type { RunsSnapshot } from "@fleetfrog/protocol/domain/activity";

export const panelQueries = {
  session: { query: CurrentSession, args: () => ({}) },
  runs: { query: LiveRuns, args: () => ({}) },
};

function role(session: AsyncResult.AsyncResult<SessionState>) {
  if (!AsyncResult.isSuccess(session)) {
    return null;
  }

  const { value } = session;

  return value._tag === "Open" ? "admin" : value._tag === "SignedIn" ? value.user.role : null;
}

export function isAdmin(session: AsyncResult.AsyncResult<SessionState>) {
  return role(session) === "admin";
}

export function canRun(session: AsyncResult.AsyncResult<SessionState>, kind: ActionKind) {
  const current = role(session);

  return current !== null && mayRun(current, actionTiers[kind]);
}

export function runsOf(result: AsyncResult.AsyncResult<RunsSnapshot>): RunsSnapshot {
  return AsyncResult.isSuccess(result)
    ? result.value
    : { active: [], latest: [], activeBatches: [] };
}
