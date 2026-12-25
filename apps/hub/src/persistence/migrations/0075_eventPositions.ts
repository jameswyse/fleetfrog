import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const eventPositions = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`alter table history_events drop column id`;
});
