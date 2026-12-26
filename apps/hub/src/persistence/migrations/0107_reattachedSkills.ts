import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const reattachedSkills = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`alter table history_skill_loads
    add column attachment text not null default '',
    add column excerpt boolean not null default false,
    drop constraint history_skill_loads_pkey,
    add primary key(owner,session,ordinal,skill,attachment)`;
  yield* sql`update history_sessions set calls_prepared_from=null
    where calls_prepared_from is not null and not purged`;
});
