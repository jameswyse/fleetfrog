import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const sessionProjects = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`alter table history_sessions add column assigned_project text
    check (not purged or assigned_project is null)`;
  yield* sql`create view retained_history_sessions as
    select owner,session,coalesce(assigned_project,project) as project,project as import_project,
      source,machine,events,target,usage_summary from history_sessions where not purged`;
  yield* sql`create function clear_session_project() returns trigger language plpgsql as $$
  begin
    new.assigned_project := null;
    return new;
  end
  $$`;
  yield* sql`create trigger clear_session_project before update of purged on history_sessions
    for each row when (new.purged) execute function clear_session_project()`;
});
