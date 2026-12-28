import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const adminApprovals = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`alter table approval_requests add column user_deleted boolean not null default false`;
});
