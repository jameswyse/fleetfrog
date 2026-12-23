import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const sessionTools = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`alter table history_sessions rename column claude_session to source_session`;
  yield* sql`alter table history_sessions add column source_tool text,
    add column usage_unresolved boolean not null default false`;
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

  yield* sql`update history_sessions set counted_chain=null,
    source_tool=case when source_session is not null then 'claude-code' end
    where not purged`;
  yield* sql`alter table history_sessions add constraint session_source
    check ((source_tool is null) = (source_session is null))`;
  yield* sql`create or replace view retained_history_sessions as
    select owner,session,coalesce(assigned_project,project) as project,project as matched_project,
      machine,events,target,counted_chain is not distinct from chain as counted,
      coalesce(source_tool,'codex') as tool,
      coalesce(source_session,session) as native_session,
      case when coalesce(assigned_project,project) is not null
        then array_remove(array[project,assigned_project] || previous_projects,null) end as required_projects,
      subagent,parent,folder,repository,started_at,active_at,prompts,title,reply,claude_collector,usage_unresolved
    from history_sessions where not purged`;
});
