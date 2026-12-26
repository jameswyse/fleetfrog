import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const reattachedSkills = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`alter table history_skill_loads
    add column attachment text not null default '',
    add column excerpt boolean not null default false,
    drop constraint history_skill_loads_pkey,
    add primary key(owner,session,ordinal,skill,attachment)`;
  yield* sql`update history_sessions s set calls_prepared_from=null
    where not s.purged and s.calls_prepared_from is not null
      and exists(select 1 from history_skill_loads l
        where l.owner=s.owner and l.session=s.session and not l.complete and l.characters is not null)`;
});
