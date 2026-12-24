import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const libraryWithoutTextIndex = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`drop index library_search`;
});
