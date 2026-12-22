import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const usage = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`create table history_responses (
    owner text not null, session uuid not null, key text not null, at timestamptz not null,
    output bigint not null,
    primary key(owner,key,session),
    foreign key(owner,session) references history_sessions on delete cascade
  )`;
  yield* sql`create index session_responses on history_responses(owner,session)`;
  yield* sql`create table history_usage (
    owner text not null, session uuid not null, start timestamptz not null, model text,
    input bigint not null, cache_read bigint not null, cache_write bigint not null,
    output bigint not null, reasoning bigint,
    foreign key(owner,session) references history_sessions on delete cascade
  )`;
  yield* sql`create index usage_by_time on history_usage(owner,start)`;
  yield* sql`create index session_usage on history_usage(owner,session)`;

  yield* sql`alter table history_sessions add column counted_chain text`;
  yield* sql`create index uncounted_sessions on history_sessions(owner,session)
    where counted_chain is distinct from chain`;

  yield* sql`drop trigger clear_history_usage on history_sessions`;
  yield* sql`drop function clear_history_usage()`;
  yield* sql`drop view retained_history_sessions`;
  yield* sql`alter table history_sessions drop column usage_summary`;
  yield* sql`create view retained_history_sessions as
    select owner,session,coalesce(assigned_project,project) as project,project as matched_project,
      machine,events,target,counted_chain is not distinct from chain as counted,
      case when claude_session is null then 'codex' else 'claude-code' end as tool,
      coalesce(claude_session,session) as native_session,
      case when coalesce(assigned_project,project) is not null
        then array_remove(array[project,assigned_project] || previous_projects,null) end as required_projects,
      subagent,parent,folder,repository,started_at,active_at,prompts,title,reply
    from history_sessions where not purged`;
});
