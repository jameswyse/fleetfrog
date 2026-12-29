import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const actionsUsage = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`create table github_actions_usage (
    connection text not null,
    day text not null,
    fetched_at timestamptz not null,
    runners_json text not null,
    primary key (connection, day)
  )`;
});
