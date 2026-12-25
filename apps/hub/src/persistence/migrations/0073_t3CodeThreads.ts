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

export const t3CodeThreads = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`alter table machines add column t3_code_version text`;

  yield* sql`alter table history_threads
    add column calls text[] not null default '{}',
    add column named_at integer not null default 0,
    add column current boolean not null default false,
    add column title text,
    add column link text,
    add column asked_at timestamptz,
    add column failures integer not null default 0`;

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
      jsonb_array_length(moves) as numbering,${fromCurrentThread(sql, linkWhileInstalled)} as thread_link
    from history_sessions h where not purged`;

  yield* sql`update history_sessions set read_events=0 where parent is null`;
});
