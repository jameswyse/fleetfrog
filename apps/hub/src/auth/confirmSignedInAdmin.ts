import { Effect } from "effect";

import { Forbidden, isSignedInAdmin } from "@fleetfrog/protocol/dashboard/rpcs";

import type { Headers } from "effect/http";

import type { DashboardSessions } from "./dashboardSessions.ts";

export const confirmSignedInAdmin = Effect.fnUntraced(function* (
  { viewer: findViewer }: Pick<DashboardSessions["Service"], "viewer">,
  headers: Headers.Headers,
) {
  const viewer = yield* findViewer(headers, "write");

  return isSignedInAdmin(viewer) ? viewer : yield* new Forbidden();
});
