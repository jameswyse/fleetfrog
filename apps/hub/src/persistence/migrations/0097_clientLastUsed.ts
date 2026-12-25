import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const clientLastUsed = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`alter table project_grants add column last_used_at timestamptz`;
});
