import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const saveWriters = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`update library_versions v set new_title=i.title from library_items i
    where i.id=v.item_id and v.expected=0 and not exists(
      select 1 from library_versions later where later.item_id=i.id and later.number is not null
        and later.new_title is not null
    )`;

  yield* sql`alter table project_records add column writer_searched boolean not null default false`;
  yield* sql`alter table library_versions add column writer_searched boolean not null default false`;
  yield* sql`create index project_records_by_time on project_records(owner,recorded_at)`;
  yield* sql`create index library_versions_by_start on library_versions(started_at)`;

  yield* sql`create view client_saves as
    select owner,record_id as id,recorded_at as at,writer_searched,
      case when kind='problem' and replaces is not null and workaround is null
        then 'report[-_ ]?problem' end as required_pattern,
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
    where v.saved_by is not null and v.number is not null`;
});
