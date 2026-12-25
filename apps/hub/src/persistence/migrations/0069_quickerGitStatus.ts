import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const quickerGitStatus = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`update settings
    set polling_json = jsonb_set(polling_json::jsonb, '{watchingStatusSeconds}', '10')::text
    where polling_json::jsonb ->> 'watchingStatusSeconds' = '30'`;
});
