import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const insights = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`alter table history_tool_calls add column duration_ms bigint`;
  yield* sql`alter table history_activity add column turn_model text,
    add column tool_ms bigint, add column turn_usage jsonb`;
  yield* sql`update history_sessions set calls_prepared_from=null
    where calls_prepared_from is not null and not purged`;
});
