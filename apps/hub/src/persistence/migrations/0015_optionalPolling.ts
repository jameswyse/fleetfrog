import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const optionalPolling = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`alter table settings alter column polling_json drop not null`;
});
