import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const searchWithinSessions = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`set local maintenance_work_mem='256MB'`;
  yield* sql`set local max_parallel_maintenance_workers=6`;
  yield* sql`drop index history_search`;
  yield* sql`create index history_search on history_events
    using gin ((array[session]),(body collate pg_c_utf8) public.gin_trgm_ops)
    with (gin_pending_list_limit=512)`;
  yield* sql`analyze history_events`;
});
