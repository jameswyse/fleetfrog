import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const backupCheck = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`alter table settings add column backup_check_json text`;
  yield* sql`create table unproven_backups (key text primary key)`;
  yield* sql`insert into unproven_backups select key from backup_runs where bytes is null`;
});
