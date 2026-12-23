import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const preferences = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`update settings
    set open_preferences_json = (open_preferences_json::jsonb #- '{slowProjectUpdates}')::text
    where open_preferences_json::jsonb ? 'slowProjectUpdates'`;
  yield* sql`update users
    set preferences_json = (preferences_json::jsonb #- '{slowProjectUpdates}')::text
    where preferences_json::jsonb ? 'slowProjectUpdates'`;
});
