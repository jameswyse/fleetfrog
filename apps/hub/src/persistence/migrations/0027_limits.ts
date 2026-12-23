import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const limits = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`alter table machines add column limits_json text`;
});
