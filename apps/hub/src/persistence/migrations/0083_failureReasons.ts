import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const failureReasons = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`alter table history_tool_calls add column reason text`;
  yield* sql`update history_sessions s set calls_prepared_from=null
    where exists(select 1 from history_tool_calls c
      where c.owner=s.owner and c.session=s.session and c.outcome<>'ok')`;
});
