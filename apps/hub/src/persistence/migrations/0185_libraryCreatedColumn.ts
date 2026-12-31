import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const libraryCreatedColumn = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  for (const { table, field } of [
    { table: "users", field: "preferences_json" },
    { table: "settings", field: "open_preferences_json" },
  ]) {
    const preferences = sql`${sql(field)}::jsonb`;
    const columns = sql`${preferences} #> '{library,hiddenColumns}'`;

    yield* sql`update ${sql(table)}
      set ${sql(field)} = jsonb_set(${preferences}, '{library,hiddenColumns}',
        (${columns}) || '["created"]'::jsonb)::text
      where jsonb_typeof(${columns}) = 'array' and not (${columns}) ? 'created'`;
  }
});
