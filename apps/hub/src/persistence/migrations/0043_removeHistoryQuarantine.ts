import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const removeHistoryQuarantine = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`drop table history_access`;
});
