import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const wrappedPrompts = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`update history_sessions set read_events=0 where source_tool in ('deepseek','grok-build')`;
});
