import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const repositoriesPermission = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`alter table machines add column allows_repositories boolean not null default true`;
});
