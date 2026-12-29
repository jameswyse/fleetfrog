import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const containerControl = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`alter table project_grants add column container_control boolean not null default false`;
});
