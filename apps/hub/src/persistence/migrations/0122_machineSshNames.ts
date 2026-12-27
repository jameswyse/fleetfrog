import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const machineSshNames = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`alter table machines add column ssh_name text`;
});
