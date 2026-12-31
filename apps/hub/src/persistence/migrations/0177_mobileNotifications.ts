import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const mobileNotifications = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`alter table dashboard_sessions add column notification_consent boolean not null default false`;
  yield* sql`create table mobile_notifications (
    device_id uuid primary key references dashboard_sessions(device_id) on delete cascade,
    destination text,
    time_zone text,
    approvals_since timestamptz,
    resets_since timestamptz,
    sent text,
    revision uuid not null default gen_random_uuid()
  )`;
});
