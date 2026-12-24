import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const eachProgram = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`alter table history_tool_calls
    drop column program,
    add column programs text[] not null default '{}'`;
  yield* sql`update history_sessions set calls_prepared_from=null
    where calls_prepared_from is not null`;
});
