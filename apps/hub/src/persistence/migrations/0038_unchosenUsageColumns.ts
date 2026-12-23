import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const unchosenUsageColumns = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`update users
    set preferences_json = (preferences_json::jsonb #- '{usage,columns}')::text
    where preferences_json::jsonb #> '{usage,columns}' = '[]'::jsonb`;
  yield* sql`update settings
    set open_preferences_json = (open_preferences_json::jsonb #- '{usage,columns}')::text
    where open_preferences_json::jsonb #> '{usage,columns}' = '[]'::jsonb`;
});
