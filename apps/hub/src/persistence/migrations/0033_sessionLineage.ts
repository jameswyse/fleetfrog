import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const sessionLineage = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`alter table history_sessions
    add column read_events integer not null default 0,
    add column sender text,
    add column responded_at timestamptz,
    add column started_by uuid,
    add column starter uuid generated always as (coalesce(parent,started_by)) stored`;
  yield* sql`create index history_sessions_by_starter
    on history_sessions(owner,starter) where starter is not null`;
  yield* sql`create index history_sessions_by_sender
    on history_sessions(owner,sender) where sender is not null`;
  yield* sql`create index undescribed_sessions
    on history_sessions(owner,session) where read_events<events`;

  yield* sql`create table history_threads (
    owner text not null, thread text not null, session uuid not null,
    primary key(owner,thread,session),
    foreign key(owner,session) references history_sessions on delete cascade
  )`;
  yield* sql`create index session_threads on history_threads(owner,session)`;

  yield* sql`with corrected as (
      update history_events set prompt=false
      where prompt and starts_with(body,'<recommended_plugins>') and body ~ ${
        "</recommended_plugins>\\s*(# AGENTS\\.md instructions.*</INSTRUCTIONS>\\s*)?" +
        "(<environment_context>.*</environment_context>\\s*)?$"
      } returning owner,session,ordinal
    )
    update history_sessions s set prompts=s.prompts-c.count
    from (
      select owner,session,count(*)::integer as count
      from corrected join history_sessions using(owner,session)
      where ordinal<events group by owner,session
    ) c
    where s.owner=c.owner and s.session=c.session`;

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
      usage_unresolved,sender,starter
    from history_sessions where not purged`;
});
