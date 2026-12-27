import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const sessionOrigins = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`alter table history_sessions add column fork_of uuid,add column scratch_project text`;
  yield* sql`alter table history_replacements add column fork_of uuid`;
  yield* sql`create index history_forks on history_sessions(owner,fork_of) where fork_of is not null`;
  yield* sql`create or replace function discard_replacement() returns trigger language plpgsql as $$
  begin
    new.moves := '[]';
    new.previous_activity_events := 0;
    new.fork_of := null;
    new.scratch_project := null;
    delete from history_replacements where owner=new.owner and session=new.session;
    return new;
  end
  $$`;

  yield* sql`create index history_scratchpads on history_sessions(owner)
    where folder like '%/scratchpad%' and not purged and parent is null`;
  yield* sql`create index history_claude_origins on history_sessions(owner,source_session)
    where source_tool='claude-code' and subagent is null and not purged`;
  yield* sql`update history_sessions set read_events=0
    where folder like '%/scratchpad%' and not purged and parent is null`;
});
