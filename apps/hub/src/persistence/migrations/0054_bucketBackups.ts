import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const bucketBackups = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`alter table settings add column backup_json text`;
  yield* sql`create table backup_runs (
    key text primary key,
    started_at timestamptz not null,
    ended_at timestamptz,
    bytes bigint,
    failure text,
    may_have_upload boolean not null default true,
    check ((ended_at is null and bytes is null and failure is null)
      or (ended_at is not null and (bytes is null) <> (failure is null)))
  )`;
});
