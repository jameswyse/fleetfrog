import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const unavailableCheckouts = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`alter table checkouts add column unavailable boolean not null default false`;
});
