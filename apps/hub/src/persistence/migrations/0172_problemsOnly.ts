import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const problemsOnly = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`update approval_requests set expires_at=now()
    where decision is null and expires_at>now() and (
      (action='ChangeSettings' and input_json::json->'change'->>'_tag'='ConfirmResult')
      or (action='DeleteRecord' and input_json::json->>'recordId' in (
        select record_id::text from project_records where kind in ('decision','result'))))`;
  yield* sql`delete from project_records where kind in ('decision','result')`;
  yield* sql`alter table project_records
    drop constraint project_records_kind_check,
    add constraint project_records_kind_check
      check (kind in ('problem','fixed','dismissed','update')),
    drop column confirmed_at,
    drop column library_item,
    drop column library_version,
    drop column source_session,
    drop column source_ordinal,
    drop column source_numbering`;
});
