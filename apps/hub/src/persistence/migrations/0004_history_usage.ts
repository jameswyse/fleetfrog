import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const historyUsage = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`alter table history_sessions add column usage_summary jsonb`;
  yield* sql`create function clear_history_usage() returns trigger language plpgsql as $$
  begin
    new.usage_summary := null;
    return new;
  end
  $$`;
  yield* sql`create trigger clear_history_usage before update of events,purged on history_sessions
    for each row when (old.usage_summary is not null and (old.events <> new.events or new.purged))
    execute function clear_history_usage()`;
});
