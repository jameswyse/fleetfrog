import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const containerCleanup = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`alter table project_grants add column container_cleanup boolean not null default false`;
  yield* sql`alter table approval_requests add column cleanup_result text`;
});
