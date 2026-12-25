import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const diskUse = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`create table disk_use (
    machine_id text primary key references machines(id) on delete cascade,
    measurement_json text not null
  )`;
});
