import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const storedInsights = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`create table insight_reports (
    owner text not null references users(id) on delete cascade,
    zone text not null, preset text not null, part text not null,
    day date not null, version text not null,
    revision uuid not null default gen_random_uuid(), report text,
    primary key(owner, zone, preset, part)
  )`;
  yield* sql`create function lock_insights(text) returns void language sql as $$
    select pg_advisory_xact_lock(hashtextextended('insights:' || $1, 0))
  $$`;
  yield* sql`create function discard_insights() returns trigger language plpgsql as $$
    begin
      perform lock_insights(old.owner);
      delete from insight_reports where owner=old.owner;
      return null;
    end
  $$`;
  yield* sql`create trigger discard_deleted_insights after delete on history_sessions
    for each row execute function discard_insights()`;
  yield* sql`create trigger discard_changed_insights after update of
    purged,project,assigned_project,previous_projects,scratch_project,replaced,copy_of on history_sessions
    for each row when (old.purged is distinct from new.purged or (old.events>0 and
      (old.project,old.assigned_project,old.previous_projects,old.scratch_project,old.replaced,old.copy_of)
      is distinct from
      (new.project,new.assigned_project,new.previous_projects,new.scratch_project,new.replaced,new.copy_of)
    )) execute function discard_insights()`;
});
