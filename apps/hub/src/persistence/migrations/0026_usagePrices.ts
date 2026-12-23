import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const usagePrices = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`alter table history_usage
    add column speed text,
    add column prompt_over integer not null default 0,
    add column cache_write_hour bigint not null default 0`;
  yield* sql`update history_sessions set counted_chain=null`;
});
