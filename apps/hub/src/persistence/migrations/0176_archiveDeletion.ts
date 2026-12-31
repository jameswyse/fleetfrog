import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const archiveDeletion = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`alter table shared_archives add column deletion_run_id text, add column repository_key text`;
  yield* sql`update shared_archives a set repository_key = r.repository_key from action_runs r where r.id = a.run_id`;
});
