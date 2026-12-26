import type { SqlClient, Statement } from "effect/sql";

export function startersInThread(
  sql: SqlClient.SqlClient,
  { owner, thread, at }: Record<"owner" | "thread" | "at", Statement.Fragment>,
) {
  return sql`(select
      case when count(distinct running.started_at)=1 then (array_agg(running.session
        order by running.fork_seen_at nulls first,running.active_at,running.session))[1] end as known,
      case when count(distinct running.started_at)>1 and count(distinct running.started_at)
          =count(distinct running.started_at) filter (where running.current)
        then array_agg(running.session order by running.active_at desc,running.session)
          filter (where running.current) end as possible
    from (
      select s.session,s.started_at,s.active_at,s.fork_seen_at,t.current
      from history_threads t join history_sessions s using(owner,session)
      where t.owner=${owner} and t.thread=${thread} and s.responded_at<${at}
      order by least(s.active_at,${at}) desc fetch first 1 row with ties
    ) running)`;
}
