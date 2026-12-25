import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const usageBranches = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`alter table history_usage add column branch text`;

  yield* sql`update history_sessions s set counted_chain=null
    where counted_chain is not null and exists (
      select 1 from history_activity a where a.owner=s.owner and a.session=s.session
        and a.source='log' and a.kind='settings' and a.details->>'branch' is not null
    )`;
});
