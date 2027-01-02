import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const machineSkills = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`alter table machines add column allows_skills boolean`;
  yield* sql`create table machine_skills (
    machine_id text primary key references machines on delete cascade,
    report_json text not null,
    checked_at timestamptz not null
  )`;
});
