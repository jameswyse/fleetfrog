import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const pullRequests = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`alter table users add column github_id text, add column github_login text`;
});
