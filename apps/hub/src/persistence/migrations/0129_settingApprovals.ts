import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const settingApprovals = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`alter table settings add column approval_revision_key uuid not null default gen_random_uuid()`;
});
