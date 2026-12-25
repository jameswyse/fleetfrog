import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const optionalFleetColumns = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const withHiddenColumns = (preferences: string) =>
    sql`jsonb_set(${sql(preferences)}::jsonb,'{fleet,hiddenColumns}',
      (${sql(preferences)}::jsonb #> '{fleet,hiddenColumns}') || '["network","temperature"]')::text`;

  yield* sql`update users set preferences_json=${withHiddenColumns("preferences_json")}
    where preferences_json is not null`;
  yield* sql`update settings set open_preferences_json=${withHiddenColumns("open_preferences_json")}
    where open_preferences_json is not null`;
});
