import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const problemReportNames = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`update project_records set writer_searched=false
    where writer_searched and recorded_by is not null and kind='problem'
      and replaces is not null and workaround is null`;
  yield* sql`update library_archives set writer_searched=false
    where writer_searched and archived_by is not null`;

  yield* sql`create or replace view client_saves as
    select owner,record_id as id,recorded_at as at,writer_searched,
      case when kind='problem' and replaces is not null and workaround is null
        then 'report[-_ ]?problem|problems[-_ ]?report' end as required_pattern,
      case when kind='problem' and replaces is not null
        then coalesce(workaround,replaces::text) else title end as text
    from project_records
    where recorded_by is not null and title is not null and kind<>'fixed'
    union all
    select i.owner,v.save_id,v.started_at,v.writer_searched,
      case when v.expected>0
        then 'expected[-_ ]?version[^[:alnum:]]*('||v.expected||'\\M|[[:alpha:]]|$)' end,
      case when v.expected>0 then i.id::text else v.new_title end
    from library_versions v join library_items i on i.id=v.item_id
    where v.saved_by is not null and v.number is not null
    union all
    select i.owner,a.id,a.archived_at,a.writer_searched,'library[-_ ]?archive',i.id::text
    from library_archives a join library_items i on i.id=a.item_id
    where a.archived_by is not null`;
});
