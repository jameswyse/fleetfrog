import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const codexResponseIds = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`create table pending_codex_counts as
    select owner,session from history_sessions order by owner,session limit 1`;
});
