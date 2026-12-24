import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const diskReadings = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`alter table machine_readings add column disks_json text not null default '{}'`;
  yield* sql`alter table machine_readings alter column disks_json drop default`;
  yield* sql`alter table machine_readings drop column disk`;
});
