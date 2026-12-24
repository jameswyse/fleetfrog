import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const sessionActivity = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`create table history_activity (
    owner text not null, session uuid not null, event integer, reader smallint not null,
    at timestamptz, until timestamptz, source text not null, kind text not null, key text not null,
    turn text, call text, request text, details jsonb not null,
    primary key(owner,session,source,kind,key),
    foreign key(owner,session) references history_sessions on delete cascade
  )`;
  yield* sql`alter table history_sessions
    add column activity_reader smallint not null default 0,
    add column activity_events integer not null default 0,
    add column activity_rows integer not null default 0,
    add column activity_chain text not null default ''`;

  yield* sql`create or replace function clear_session_metadata() returns trigger language plpgsql as $$
  begin
    new.assigned_project := null;
    new.previous_projects := '{}';
    new.usage_unresolved := false;
    new.source_tool := null;
    new.source_session := null;
    new.claude_collector := null;
    new.subagent := null;
    new.parent := null;
    new.fork_seen_at := null;
    new.copy_of := null;
    new.unshared := '{}';
    new.compared_events := 0;
    new.unplaced_fork_of := null;
    new.sender := null;
    new.started_by := null;
    new.responded_at := null;
    new.read_events := 0;
    new.folder := null;
    new.repository := null;
    new.started_at := null;
    new.active_at := null;
    new.prompts := 0;
    new.title := null;
    new.reply := null;
    new.worked := 0;
    new.activity_reader := 0;
    new.activity_events := 0;
    new.activity_rows := 0;
    new.activity_chain := '';
    return new;
  end
  $$`;

  yield* sql`create or replace function purge_codex_session(account text, native_id uuid) returns void language plpgsql as $$
  declare
    doomed uuid[];
  begin
    with recursive family as (
      select native_id as id
      union
      select h.session from history_sessions h join family f on h.parent=f.id where h.owner=account
    )
    select array_agg(id) into doomed from family;
    insert into history_sessions(owner,session,purged) select account,id,true from unnest(doomed) id
    on conflict(owner,session) do update set purged=true,project=null,machine=null,
      pieces=0,chain='',events=0,target=0,pending=0;
    update history_sessions set started_by=null where owner=account and started_by=any(doomed);
    update history_sessions set copy_of=null,unshared='{}',compared_events=0
      where owner=account and copy_of=any(doomed);
    delete from history_threads where owner=account and session=any(doomed);
    delete from history_parts where owner=account and session=any(doomed);
    delete from history_events where owner=account and session=any(doomed);
    delete from history_activity where owner=account and session=any(doomed);
  end
  $$`;
});
