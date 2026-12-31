import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const linkedMachines = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`alter table machines add column link_group text`;
});
