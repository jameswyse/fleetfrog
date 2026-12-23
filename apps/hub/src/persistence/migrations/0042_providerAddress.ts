import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const providerAddress = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`update settings set auth_json=(auth_json::jsonb #- '{oidc,dashboardUrl}')::text`;
});
