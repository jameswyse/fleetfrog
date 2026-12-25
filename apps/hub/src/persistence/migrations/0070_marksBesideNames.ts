import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const marksBesideNames = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const hideColumn = Effect.fnUntraced(function* (view: string, column: string) {
    const path = `{${view},hiddenColumns}`;

    for (const { table, preferences } of [
      { table: "users", preferences: "preferences_json" },
      { table: "settings", preferences: "open_preferences_json" },
    ]) {
      const saved = sql`${sql(preferences)}::jsonb`;

      yield* sql`update ${sql(table)}
        set ${sql(preferences)} = jsonb_set(${saved}, ${path}::text[],
          (${saved} #> ${path}::text[]) || to_jsonb(${column}::text))::text
        where not ${saved} #> ${path}::text[] @> to_jsonb(${column}::text)
          and ${saved} #>> ${`{${view},sort,by}`}::text[] is distinct from ${column}`;
    }
  });

  yield* hideColumn("fleet", "status");
  yield* hideColumn("sessions", "agent");
});
