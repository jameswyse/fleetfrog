import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const receiptIndex = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`alter index history_records set (fastupdate=off)`;
  yield* sql`select gin_clean_pending_list('history_records')`;
});
