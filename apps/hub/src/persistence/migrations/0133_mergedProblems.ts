import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const mergedProblems = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`alter table project_records add column merged_into uuid`;
});
