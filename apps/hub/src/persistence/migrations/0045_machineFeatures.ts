import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const machineFeatures = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`alter table machines
    add column purpose text,
    add column has_repositories boolean not null default true,
    add column has_sessions boolean not null default true`;
});
