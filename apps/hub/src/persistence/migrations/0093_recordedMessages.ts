import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const recordedMessages = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`alter table project_records add column source_session uuid,
    add column source_ordinal integer,add column source_numbering integer,
    add check (num_nulls(source_session,source_ordinal,source_numbering) in (0,3))`;
});
