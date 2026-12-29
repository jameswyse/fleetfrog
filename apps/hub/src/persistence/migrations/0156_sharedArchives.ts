import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const sharedArchives = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`create table shared_archives (
    id text primary key,
    run_id text unique not null,
    source_machine_id text not null,
    source_machine text not null,
    share text not null,
    record_json text not null,
    archived_at timestamptz not null
  )`;
});
