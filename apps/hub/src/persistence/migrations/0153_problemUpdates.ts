import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const problemUpdates = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`alter table project_records
    drop constraint project_records_kind_check,
    add constraint project_records_kind_check
      check (kind in ('decision','result','problem','fixed','dismissed','update')),
    add column update_version integer not null default 1`;
  yield* sql`create index problem_updates on project_records(owner,project_id,coalesce(merged_into,series),sequence)
    where kind='update' and title is not null`;
});
