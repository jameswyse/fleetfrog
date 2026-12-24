import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const networkAndTemperature = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`alter table machine_readings
    add column network_received real,
    add column network_sent real,
    add column cpu_celsius real`;
});
