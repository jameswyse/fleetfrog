import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const sessionIndexes = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`drop index history_timeline`;
  yield* sql`create index history_calls on history_events(owner,session,(details::json->>'call'))
    where kind in ('call','result')`;
  yield* sql`create index history_reported_usage on history_events(owner,session,ordinal)
    where kind='usage'`;
});
