import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const gpuReadings = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`alter table machine_readings add column gpu real`;
});
