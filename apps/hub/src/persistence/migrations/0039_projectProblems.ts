import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const projectProblems = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`alter table project_records
    drop constraint project_records_kind_check,
    add constraint project_records_kind_check
      check (kind in ('decision','result','problem','fixed','dismissed')),
    add column workaround text,
    add column cost text`;
});
