import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const agentPermissions = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`alter table machines add column allowed_tiers_json text`;
  yield* sql`alter table approval_requests add column agent_result text`;
});
