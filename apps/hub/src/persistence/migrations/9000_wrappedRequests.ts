import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const wrappedRequests = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`update history_sessions set read_events=0
    where not purged and read_events>0 and (
      title like '[T3 Code:%' or (owner,session) in (
        select owner,session from history_events where prompt
          and body collate pg_c_utf8 like '%<user_request>%'
      )
    )`;
});
