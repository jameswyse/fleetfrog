import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const cacheHitRate = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`alter table history_usage add column cache_reported boolean not null default false`;
  yield* sql`update history_sessions s set counted_chain=null
    where counted_chain is not null and exists (
      select 1 from history_usage u where u.owner=s.owner and u.session=s.session
    )`;
  yield* sql`update users
    set preferences_json=jsonb_insert(preferences_json::jsonb,'{usage,columns,-1}','"cacheHitRate"',true)::text
    where preferences_json::jsonb #> '{usage,columns}' is not null`;
  yield* sql`update settings
    set open_preferences_json=jsonb_insert(open_preferences_json::jsonb,'{usage,columns,-1}','"cacheHitRate"',true)::text
    where open_preferences_json::jsonb #> '{usage,columns}' is not null`;
});
