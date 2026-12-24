import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const unusedIndexes = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`drop index library_search`;
  yield* sql`drop index history_tool_calls_by_identity`;
});
