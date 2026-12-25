import { Effect } from "effect";

import { Forbidden, isSignedInAdmin } from "@fleetfrog/protocol/dashboard/rpcs";

import type { Headers } from "effect/http";

import type { DashboardSessions } from "./dashboardSessions.ts";

export const confirmSignedInAdmin = Effect.fnUntraced(function* (
  sessions: Pick<DashboardSessions["Service"], "viewer">,
  headers: Headers.Headers,
) {
  const viewer = yield* sessions.viewer(headers, "write");

  return isSignedInAdmin(viewer) ? viewer : yield* new Forbidden();
});
