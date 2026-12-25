import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const ignoredGithubOwners = SqlClient.SqlClient.use(
  (sql) => sql`update settings
    set github_json = jsonb_build_object(
      'connections', github_json::jsonb,
      'ignored', '[]'::jsonb
    )::text
    where github_json is not null`,
).pipe(Effect.asVoid);
