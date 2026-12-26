import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const callIdentities = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`create index history_tool_calls_by_identity
    on history_tool_calls(identity) where identity is not null`;
});
