import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const backupFolder = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`alter table settings add column backup_folder_json text, add column backup_policy_json text`;
  yield* sql`create table folder_backups (
    destination text not null,
    key text not null,
    started_at timestamptz not null,
    ended_at timestamptz,
    bytes bigint,
    stamp text,
    failure text,
    primary key (destination,key),
    check ((bytes is null) = (stamp is null)),
    check ((ended_at is null and bytes is null and failure is null)
      or (ended_at is not null and (bytes is null) <> (failure is null)))
  )`;
});
