import type { SqlClient, Statement } from "effect/sql";

export function recordedFiles(sql: SqlClient.SqlClient, activity: Statement.Fragment) {
  return sql`${activity} a join retained_history_sessions s using(owner,session)
    cross join lateral (
      select case when starts_with(r.path,'/') or s.folder is null then r.path
          else s.folder || '/' || regexp_replace(r.path,'^[.]/+','') end as path,r.added,r.removed
      from jsonb_to_recordset(a.details->'files') as r(path text,added float8,removed float8)
    ) f`;
}

export function madeEdits(sql: SqlClient.SqlClient) {
  return sql`a.kind='tool' and a.details->'files' is not null and a.reader>0
    and a.details->>'outcome' is distinct from 'denied'
    and (a.details->>'name' is distinct from 'file-change' or a.details->>'outcome'='ok')`;
}

export function latestFirst(sql: SqlClient.SqlClient) {
  return sql`a.at desc nulls last,a.event desc nulls last`;
}
