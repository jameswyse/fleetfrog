import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const savedTitles = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`alter table history_sessions add column saved_title text`;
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
});
