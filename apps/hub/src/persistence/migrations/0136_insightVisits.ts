import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const insightVisits = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`alter table insight_reports add column last_opened timestamptz, alter column version drop not null`;
  yield* sql`update insight_reports set last_opened=day::timestamp at time zone
    case when zone in (select name from pg_timezone_names) then zone else 'UTC' end`;
  yield* sql`alter table insight_reports alter column last_opened set not null,
    alter column last_opened set default now()`;
  yield* sql`create or replace function discard_insights() returns trigger language plpgsql as $$
    begin
      perform lock_insights(old.owner);
      update insight_reports set report=null,version=null,revision=gen_random_uuid()
        where owner=old.owner and version is not null;
      return null;
    end
  $$`;
});
