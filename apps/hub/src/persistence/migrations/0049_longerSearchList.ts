import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const longerSearchList = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`alter index history_search set (gin_pending_list_limit=65536)`;
});
