import { Effect } from "effect";
import { SqlClient } from "effect/sql";

import type { Statement } from "effect/sql";

function fromCurrentThread(sql: SqlClient.SqlClient, shown: Statement.Fragment) {
  const latest = sql`coalesce(h.copy_of,h.session)`;

  const isReadableWithSession = sql`(coalesce(h.assigned_project,h.project) is null
    or coalesce(c.assigned_project,c.project) is not null
      and array_remove(array[c.project,c.assigned_project] || c.previous_projects,null)
        <@ (array[h.project,h.assigned_project] || h.previous_projects))`;

  return sql`(
    select ${shown} from history_sessions c join history_threads t using(owner,session)
    where c.owner=h.owner and t.current and (c.session=${latest} or c.copy_of=${latest})
      and (c.session=h.session or ${isReadableWithSession})
    order by c.session=h.session desc,c.active_at desc nulls last,c.session limit 1
  )`;
}

export const threadGroups = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`alter table history_sessions
    add column thread_role text check (thread_role in ('latest','earlier')),
    add column placed_under uuid,
    add column place_evidence uuid[],
    add column possible_starters uuid[],
    add column listed_under uuid generated always as (
      case when thread_role is null then coalesce(parent,started_by,possible_starters[1]) else placed_under end
    ) stored`;
  yield* sql`create index history_sessions_by_place
    on history_sessions(owner,listed_under) where listed_under is not null`;

  const linkWhileInstalled = sql`(select t.link from machines m
    where m.id=c.machine and m.t3_code_version is not null)`;

  yield* sql`create or replace view retained_history_sessions as
    select owner,session,coalesce(assigned_project,project) as project,project as matched_project,
      machine,events,target,counted_chain is not distinct from chain as counted,
      coalesce(source_tool,'codex') as tool,
      coalesce(source_session,session) as native_session,
      case when coalesce(assigned_project,project) is not null
        then array_remove(array[project,assigned_project] || previous_projects,null) end as required_projects,
      subagent,parent,folder,repository,started_at,active_at,prompts,
      coalesce(${fromCurrentThread(sql, sql`t.title`)},title) as title,
      reply,claude_collector,
      usage_unresolved,sender,starter,copy_of,unshared,unplaced_fork_of,fork_seen_at,worked,
      activity_reader>0 as has_activity,
      calls_prepared_from is not distinct from (chain || '/' || activity_events::text || '/' || activity_chain) as calls_prepared,
      jsonb_array_length(moves) as numbering,${fromCurrentThread(sql, linkWhileInstalled)} as thread_link,
      listed_under,
      case when thread_role is null then possible_starters else place_evidence end as place_evidence
    from history_sessions h where not purged`;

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
    new.thread_role := null;
    new.placed_under := null;
    new.place_evidence := null;
    new.possible_starters := null;
    new.responded_at := null;
    new.read_events := 0;
    new.folder := null;
    new.repository := null;
    new.started_at := null;
    new.active_at := null;
    new.prompts := 0;
    new.title := null;
    new.saved_title := null;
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
    update history_sessions set possible_starters=null
      where owner=account and possible_starters && doomed;
    update history_sessions set placed_under=null
      where owner=account and listed_under=any(doomed) and thread_role is not null;
    update history_sessions set read_events=0
      where owner=account and not purged and session in (
        select mate.session from history_threads t join history_threads mate using(owner,thread)
        where t.owner=account and t.session=any(doomed)
      );
    update history_sessions set copy_of=null,unshared='{}',compared_events=0
      where owner=account and copy_of=any(doomed);
    delete from history_threads where owner=account and session=any(doomed);
    delete from history_parts where owner=account and session=any(doomed);
    delete from history_events where owner=account and session=any(doomed);
    delete from history_activity where owner=account and session=any(doomed);
    delete from history_tool_calls where owner=account and session=any(doomed);
  end
  $$`;

  yield* sql`update history_sessions set read_events=0 where not purged and parent is null`;
});
