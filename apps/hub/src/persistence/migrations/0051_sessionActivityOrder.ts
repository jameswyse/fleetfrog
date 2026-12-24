import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const sessionActivityOrder = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`alter table history_sessions add column worked bigint not null default 0`;
  yield* sql`create index history_sessions_by_activity
    on history_sessions(owner,active_at desc nulls last,session) where not purged`;
  yield* sql`create or replace view retained_history_sessions as
    select owner,session,coalesce(assigned_project,project) as project,project as matched_project,
      machine,events,target,counted_chain is not distinct from chain as counted,
      coalesce(source_tool,'codex') as tool,
      coalesce(source_session,session) as native_session,
      case when coalesce(assigned_project,project) is not null
        then array_remove(array[project,assigned_project] || previous_projects,null) end as required_projects,
      subagent,parent,folder,repository,started_at,active_at,prompts,title,reply,claude_collector,
      usage_unresolved,sender,starter,copy_of,unshared,unplaced_fork_of,fork_seen_at,worked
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
    return new;
  end
  $$`;
  yield* sql`update history_sessions set read_events=0`;

  const hidden = (preferences: string) =>
    sql`(${sql(preferences)}::jsonb #> '{sessions,hiddenColumns}')`;

  const withNewColumns = (preferences: string) =>
    sql`jsonb_set(${sql(preferences)}::jsonb,'{sessions,hiddenColumns}',
      case when ${hidden(preferences)} @> '["active"]' and not ${hidden(preferences)} @> '["started"]'
        then (${hidden(preferences)} - 'active') || '["started"]' else ${hidden(preferences)} end
      || '["duration","working"]')::text`;

  yield* sql`update users set preferences_json=${withNewColumns("preferences_json")}
    where ${hidden("preferences_json")} is not null`;
  yield* sql`update settings set open_preferences_json=${withNewColumns("open_preferences_json")}
    where ${hidden("open_preferences_json")} is not null`;
});
