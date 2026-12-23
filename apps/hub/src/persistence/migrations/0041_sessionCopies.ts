import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const sessionCopies = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`alter table history_sessions
    add column copy_of uuid,
    add column unshared integer[] not null default '{}',
    add column compared_events integer not null default 0,
    add column unplaced_fork_of uuid`;
  yield* sql`create index history_sessions_by_copy
    on history_sessions(owner,copy_of) where copy_of is not null`;
  yield* sql`create index history_sessions_by_unplaced_fork
    on history_sessions(owner,unplaced_fork_of) where unplaced_fork_of is not null`;
  yield* sql`create index uncompared_sessions
    on history_sessions(owner,session) where compared_events<events`;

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
  end
  $$`;

  yield* sql`create or replace view retained_history_sessions as
    select owner,session,coalesce(assigned_project,project) as project,project as matched_project,
      machine,events,target,counted_chain is not distinct from chain as counted,
      coalesce(source_tool,'codex') as tool,
      coalesce(source_session,session) as native_session,
      case when coalesce(assigned_project,project) is not null
        then array_remove(array[project,assigned_project] || previous_projects,null) end as required_projects,
      subagent,parent,folder,repository,started_at,active_at,prompts,title,reply,claude_collector,
      usage_unresolved,sender,starter,copy_of,unshared,unplaced_fork_of,fork_seen_at
    from history_sessions where not purged`;
});
