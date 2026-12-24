import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const githubOwners = SqlClient.SqlClient.use(
  (sql) => sql`update settings
    set github_json = jsonb_build_array(
      github_json::jsonb || jsonb_build_object('owner', lower(github_json::jsonb->>'login'))
    )::text
    where github_json is not null`,
).pipe(Effect.asVoid);
