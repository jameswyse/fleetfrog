import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const projectRecords = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`create table project_records (
    owner text not null, project_id text not null, command_id uuid not null,
    record_id uuid primary key default gen_random_uuid(),
    sequence bigint generated always as identity,
    series uuid not null, replaces uuid, recorded_by uuid,
    kind text not null check (kind in ('decision','result')),
    title text, explanation text, recorded_at timestamptz not null default clock_timestamp(),
    confirmed_at timestamptz check (kind='result' or confirmed_at is null),
    foreign key (owner,project_id) references projects on delete cascade,
    unique (owner,project_id,command_id)
  )`;
  yield* sql`alter table history_events add column record_ids uuid[], add column record_call text`;
  yield* sql`create index history_records on history_events using gin(record_ids) where record_ids is not null`;
  yield* sql`alter table history_sessions add column fork_seen_at timestamptz`;
  yield* sql`create function clear_session_fork() returns trigger language plpgsql as $$
    begin
      new.fork_seen_at := null;
      return new;
    end
  $$`;
  yield* sql`create trigger clear_session_fork before update of purged on history_sessions
    for each row when (new.purged) execute function clear_session_fork()`;
});
