import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const preparedCalls = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const source = sql`(chain || '/' || activity_events::text || '/' || activity_chain)`;

  yield* sql`create table history_tool_calls (
    owner text not null, session uuid not null, ordinal integer not null,
    identity uuid, at timestamptz not null, model text, tool text not null, program text,
    outcome text, repeated boolean not null,
    primary key(owner,session,ordinal),
    foreign key(owner,session) references history_sessions on delete cascade
  )`;
  yield* sql`create index history_tool_calls_by_identity
    on history_tool_calls(identity) where identity is not null`;
  yield* sql`create index history_turns_and_compactions on history_activity(owner,kind,key,at)
    where kind in ('turn','compaction')`;

  yield* sql`alter table history_sessions add column calls_prepared_from text`;
  yield* sql`create index unprepared_sessions on history_sessions(active_at desc nulls last)
    where not purged and calls_prepared_from is distinct from ${source}`;

  yield* sql`create or replace view retained_history_sessions as
    select owner,session,coalesce(assigned_project,project) as project,project as matched_project,
      machine,events,target,counted_chain is not distinct from chain as counted,
      coalesce(source_tool,'codex') as tool,
      coalesce(source_session,session) as native_session,
      case when coalesce(assigned_project,project) is not null
        then array_remove(array[project,assigned_project] || previous_projects,null) end as required_projects,
      subagent,parent,folder,repository,started_at,active_at,prompts,title,reply,claude_collector,
      usage_unresolved,sender,starter,copy_of,unshared,unplaced_fork_of,fork_seen_at,worked,
      activity_reader>0 as has_activity,
      calls_prepared_from is not distinct from ${source} as calls_prepared
    from history_sessions where not purged`;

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
    new.calls_prepared_from := null;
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
    delete from history_tool_calls where owner=account and session=any(doomed);
  end
  $$`;
});
