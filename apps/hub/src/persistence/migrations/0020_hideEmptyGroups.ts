import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const hideEmptyGroups = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`update users
    set preferences_json =
      jsonb_set(preferences_json::jsonb, '{fleet,hideEmptyGroups}', 'false')::text
    where preferences_json is not null`;
  yield* sql`update settings
    set open_preferences_json =
      jsonb_set(open_preferences_json::jsonb, '{fleet,hideEmptyGroups}', 'false')::text
    where open_preferences_json is not null`;
});
