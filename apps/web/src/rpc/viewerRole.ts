import { AsyncResult } from "effect/reactivity";

import { actionTiers, type ActionKind } from "@fleetfrog/protocol/domain/action";
import { mayRun } from "@fleetfrog/protocol/domain/user";

import type { SessionState } from "./SessionService.ts";

function viewerRole(session: AsyncResult.AsyncResult<SessionState>) {
  if (!AsyncResult.isSuccess(session)) {
    return null;
  }

  const { value } = session;

  return value._tag === "Open" ? "admin" : value._tag === "SignedIn" ? value.user.role : null;
}

export function isAdmin(session: AsyncResult.AsyncResult<SessionState>) {
  return viewerRole(session) === "admin";
}

export function canRun(session: AsyncResult.AsyncResult<SessionState>, kind: ActionKind) {
  const role = viewerRole(session);

  return role !== null && mayRun(role, actionTiers[kind]);
}
