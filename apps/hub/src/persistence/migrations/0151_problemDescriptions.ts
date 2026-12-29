import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const problemDescriptions = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`alter table project_records add column description text`;
});
