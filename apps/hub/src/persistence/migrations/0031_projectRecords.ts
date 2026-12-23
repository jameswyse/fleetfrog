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
  yield* sql`alter table history_events add column record_receipts text[]`;
  yield* sql`create index history_records on history_events using gin(record_receipts) where record_receipts is not null`;
  yield* sql`alter table history_sessions add column fork_seen_at timestamptz`;

  yield* sql`create or replace function clear_session_metadata() returns trigger language plpgsql as $$
  begin
    new.assigned_project := null;
    new.previous_projects := '{}';
    new.claude_session := null;
    new.claude_collector := null;
    new.subagent := null;
    new.parent := null;
    new.fork_seen_at := null;
    new.folder := null;
    new.repository := null;
    new.started_at := null;
    new.active_at := null;
    new.prompts := 0;
    new.title := null;
    new.reply := null;
    return new;
  end
  $$`;
});
