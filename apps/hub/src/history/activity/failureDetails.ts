import type { SqlClient } from "effect/sql";

interface OutputLength {
  readonly opening: number;
  readonly ending: number;
}

export function failureDetails(sql: SqlClient.SqlClient, { opening, ending }: OutputLength) {
  return sql`left join lateral (
      select a.details->'exitCode' as "exitCode",a.details->>'error' as error
      from history_activity a
      where a.owner=c.owner and a.session=c.session and a.source='log' and a.kind='tool'
        and a.key=e.details::json->>'call' and a.reader>0 limit 1
    ) recorded on true
    left join lateral (
      select case when length(r.body)>${opening + ending}::integer
        then left(r.body,${opening}::integer) || E'\n…\n' || right(r.body,${ending}::integer)
        else r.body end as output
      from history_events r where r.owner=c.owner and r.session=c.session and r.kind='result'
        and r.details::json->>'call'=e.details::json->>'call' and r.ordinal>c.ordinal
      order by r.ordinal limit 1
    ) result on true`;
}
