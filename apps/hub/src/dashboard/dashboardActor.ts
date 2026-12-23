import { Effect } from "effect";

import { CurrentViewer } from "@fleetfrog/protocol/dashboard/rpcs";

import { AuditLog } from "../activity/auditLog.ts";

export const dashboardActor = Effect.gen(function* () {
  const viewer = yield* CurrentViewer;

  return viewer._tag === "Anyone"
    ? null
    : yield* AuditLog.use((audit) => audit.person(viewer.userId));
});
