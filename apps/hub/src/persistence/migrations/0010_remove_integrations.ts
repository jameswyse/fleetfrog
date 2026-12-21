import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const removeIntegrations = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`alter table machines drop column t3code_json`;
  yield* sql`alter table settings drop column integrations_json`;
  yield* sql`update hub_events
    set event_json = (event_json::jsonb - 'integrations')::text
    where event_json ~ '"_tag"[[:space:]]*:[[:space:]]*"IntegrationsChanged"'`;
});
