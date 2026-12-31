import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const packageCacheEvents = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`alter table approval_requests add column cache_result text`;
});
