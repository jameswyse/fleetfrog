import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const diskGrowth = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`alter table disk_use
    add column previous_measurement_json text,
    add column growth_json text`;
});
