import { Effect } from "effect";
import { SqlClient } from "effect/sql";

const projectsView = JSON.stringify({
  projects: {
    sort: { by: "name", descending: false },
    compact: true,
    grouped: true,
    hideEmptyGroups: false,
    hiddenColumns: [],
  },
});

export const addProjectsView = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`update users
    set preferences_json = (preferences_json::jsonb || ${projectsView}::jsonb)::text
    where preferences_json is not null`;
  yield* sql`update settings
    set open_preferences_json = (open_preferences_json::jsonb || ${projectsView}::jsonb)::text
    where open_preferences_json is not null`;
});
