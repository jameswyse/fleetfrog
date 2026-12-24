import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const machineLinks = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`alter table machines add column links_json text not null default '[]'`;
});
