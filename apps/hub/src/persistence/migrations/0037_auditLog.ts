import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const auditLog = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`alter table hub_events
    add column event text not null generated always as (substring(event_json from '"_tag"[[:space:]]*:[[:space:]]*"([A-Za-z]+)"')) stored,
    add column actor text generated always as (substring(actor_json from '"userId"[[:space:]]*:[[:space:]]*"([0-9a-fA-F-]+)"')) stored,
    add column owner text references users(id) on delete cascade,
    add column detail_json text,
    add check (detail_json is null or owner is not null)`;
  yield* sql`create index hub_events_owner on hub_events(owner)`;
  yield* sql`alter table action_batches
    add column requester text generated always as (substring(requested_by_json from '"userId"[[:space:]]*:[[:space:]]*"([0-9a-fA-F-]+)"')) stored`;
  yield* sql`create index action_runs_finished on action_runs(finished_at)`;
  yield* sql`alter table projects add column pending_by text`;
});
