import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const clientProjects = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`alter table project_grants
    drop constraint project_grants_pkey,
    add primary key (owner, id),
    add column label text,
    add column revision integer not null default 1 check (revision > 0),
    add column project_ids text[],
    add check (project_ids is null or (
      access = 'read' and cardinality(project_ids) > 0 and array_position(project_ids,null) is null
    ))`;

  yield* sql`alter table history_sessions add column previous_projects text[] not null default '{}'
    check (not purged or cardinality(previous_projects) = 0)`;
  yield* sql`create or replace view retained_history_sessions as
    select owner,session,coalesce(assigned_project,project) as project,project as import_project,
      source,machine,events,target,usage_summary,
      case when claude_session is null then 'codex' else 'claude-code' end as tool,
      coalesce(claude_session,session) as native_session,
      array_remove(array[project,assigned_project] || previous_projects,null) as required_projects
    from history_sessions where not purged`;
  yield* sql`create or replace function clear_session_metadata() returns trigger language plpgsql as $$
  begin
    new.assigned_project := null;
    new.previous_projects := '{}';
    new.claude_session := null;
    return new;
  end
  $$`;
});
