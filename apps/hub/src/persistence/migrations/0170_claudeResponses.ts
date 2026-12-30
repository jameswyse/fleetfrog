import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const claudeResponses = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`alter table history_responses add column progress boolean not null default false`;
  yield* sql`update history_sessions set counted_chain=null,calls_prepared_from=null
    where source_tool='claude-code' and (counted_chain is not null or calls_prepared_from is not null)`;
});
