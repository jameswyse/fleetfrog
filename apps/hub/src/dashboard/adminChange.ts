import { Effect } from "effect";

import { AuditLog } from "../activity/auditLog.ts";
import { confirmSignedInAdmin } from "../auth/confirmSignedInAdmin.ts";
import { DashboardSessions } from "../auth/dashboardSessions.ts";

import type { Headers } from "effect/http";

import type { SharedEvent } from "@fleetfrog/protocol/domain/hubEvent";

export const adminChange = Effect.gen(function* () {
  const sessions = yield* DashboardSessions;
  const audit = yield* AuditLog;

  return (headers: Headers.Headers) => (event: SharedEvent) =>
    confirmSignedInAdmin(sessions, headers).pipe(
      Effect.flatMap(({ userId }) => audit.person(userId)),
      Effect.flatMap((by) => audit.record(event, by)),
    );
});
