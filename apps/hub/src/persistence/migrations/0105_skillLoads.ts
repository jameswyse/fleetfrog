import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const skillLoads = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`create table history_skill_loads (
    owner text not null, session uuid not null, ordinal integer not null,
    identity uuid, at timestamptz not null, model text, skill text not null,
    characters integer, complete boolean not null, repeat text, linkable boolean not null,
    primary key(owner,session,ordinal,skill),
    foreign key(owner,session,ordinal) references history_events(owner,session,ordinal) on delete cascade
  )`;
  yield* sql`update history_sessions set calls_prepared_from=null
    where calls_prepared_from is not null and not purged`;
});
