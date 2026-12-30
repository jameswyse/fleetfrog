import type { SqlClient, Statement } from "effect/sql";

export function startersInThread(
  sql: SqlClient.SqlClient,
  { candidates, at }: Record<"candidates" | "at", Statement.Fragment>,
) {
  return sql`(select
      case when count(distinct running.started_at)=1 then (array_agg(running.session
        order by running.fork_seen_at nulls first,running.active_at,running.session))[1] end as known,
      case when count(distinct running.started_at)>1 and count(distinct running.started_at)
          =count(distinct running.started_at) filter (where running.current)
        then array_agg(running.session order by running.active_at desc,running.session)
          filter (where running.current) end as possible
    from (
      select s.* from (${candidates}) s where s.responded_at<${at}
      order by least(s.active_at,${at}) desc fetch first 1 row with ties
    ) running)`;
}
