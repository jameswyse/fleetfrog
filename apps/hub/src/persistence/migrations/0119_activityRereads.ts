import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const activityRereads = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`alter table history_activity add column awaiting_reread boolean not null default false`;
  yield* sql`alter table history_sessions add column previous_activity_events integer not null default 0`;

  yield* sql`create or replace function discard_replacement() returns trigger language plpgsql as $$
  begin
    new.moves := '[]';
    new.previous_activity_events := 0;
    delete from history_replacements where owner=new.owner and session=new.session;
    return new;
  end
  $$`;
});
