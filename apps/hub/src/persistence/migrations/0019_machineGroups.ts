import { Effect } from "effect";
import { SqlClient } from "effect/sql";

const defaultFleetView = JSON.stringify({
  fleet: { sort: null, compact: false, grouped: true, hiddenColumns: [] },
});

export const machineGroups = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    create table machine_groups (
      id text primary key,
      name text not null,
      color text,
      icon text
    )
  `;
  yield* sql`create unique index machine_groups_name on machine_groups (lower(name))`;
  yield* sql`alter table machines
    add column group_id text references machine_groups (id) on delete set null`;
  yield* sql`update users
    set preferences_json = (preferences_json::jsonb || ${defaultFleetView}::jsonb)::text
    where preferences_json is not null`;
  yield* sql`update settings
    set open_preferences_json = (open_preferences_json::jsonb || ${defaultFleetView}::jsonb)::text
    where open_preferences_json is not null`;
});
