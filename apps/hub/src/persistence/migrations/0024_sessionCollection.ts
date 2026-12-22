import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const sessionCollection = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`alter table machines
    add column owner text references users(id) on delete set null,
    add column uncollected_tools text[] not null default '{}',
    add column session_counts_json text`;
  yield* sql`update machines set owner=(
    select id from users where role='admin' order by created_at,id limit 1
  )`;

  yield* sql`drop view retained_history_sessions`;
  yield* sql`alter table history_sessions
    drop constraint history_sessions_check,
    add constraint purged_sessions_keep_nothing check (not purged or project is null),
    add column subagent text,
    add column parent uuid,
    add column folder text,
    add column repository text,
    add column started_at timestamptz,
    add column active_at timestamptz,
    add column prompts integer not null default 0,
    add column title text,
    add column reply text`;
  yield* sql`update history_sessions h set repository=s.repository
    from history_sources s where s.id=h.source and not h.purged`;
  yield* sql`alter table history_sessions drop column source`;
  yield* sql`drop table history_sources`;

  yield* sql`alter table history_events add column prompt boolean not null default false`;

  yield* sql`create or replace function clear_session_metadata() returns trigger language plpgsql as $$
  begin
    new.assigned_project := null;
    new.previous_projects := '{}';
    new.claude_session := null;
    new.subagent := null;
    new.parent := null;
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
    delete from history_parts where owner=account and session=any(doomed);
    delete from history_events where owner=account and session=any(doomed);
  end
  $$`;

  yield* sql`update history_events set prompt=true where kind='user'
    and body !~ '^# AGENTS[.]md instructions for [^[:cntrl:]]+[[:space:]]+<INSTRUCTIONS>'
    and not (starts_with(body,'<environment_context>')
      and body ~ '</environment_context>[[:space:]]*$')`;
  yield* sql`with dated as (
    select owner,session,ordinal,kind,body,prompt,
      case when pg_input_is_valid(details::json->>'at','timestamptz')
        then (details::json->>'at')::timestamptz end as at
    from history_events
  ), summaries as (
    select owner,session,min(at) as started_at,max(at) as active_at,
      max(body) filter (where ordinal=0 and octet_length(body)<=4096 and starts_with(body,'/')) as folder,
      (array_agg(left(body,180) order by ordinal desc) filter (where kind='assistant'))[1] as reply,
      (array_agg(left(body,180) order by ordinal) filter (where prompt))[1] as title,
      count(*) filter (where prompt) as prompts
    from dated group by owner,session
  )
  update history_sessions h set started_at=s.started_at,active_at=s.active_at,folder=s.folder,
    reply=s.reply,title=s.title,prompts=s.prompts
  from summaries s where s.owner=h.owner and s.session=h.session`;

  yield* sql`create view retained_history_sessions as
    select owner,session,coalesce(assigned_project,project) as project,project as matched_project,
      machine,events,target,usage_summary,
      case when claude_session is null then 'codex' else 'claude-code' end as tool,
      coalesce(claude_session,session) as native_session,
      case when coalesce(assigned_project,project) is not null
        then array_remove(array[project,assigned_project] || previous_projects,null) end as required_projects,
      subagent,parent,folder,repository,started_at,active_at,prompts,title,reply
    from history_sessions where not purged`;
  yield* sql`create index history_sessions_by_start
    on history_sessions(owner,started_at desc nulls last,session) where not purged`;
  yield* sql`create index history_sessions_by_parent
    on history_sessions(owner,parent) where parent is not null`;
  yield* sql`create index history_prompts on history_events(owner,session,ordinal) where prompt`;
});
