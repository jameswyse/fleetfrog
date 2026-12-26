import { readableBy, type HistoryReader } from "../visibleHistory.ts";
import { isFirstCopy, placeInTime, type periodOf } from "./activityGroups.ts";

import type { SqlClient, Statement } from "effect/sql";

export function activityCopies(
  sql: SqlClient.SqlClient,
  reader: HistoryReader,
  kind: "turn" | "compaction",
  outcome: Statement.Fragment,
  holds: ReturnType<typeof periodOf>["holds"],
) {
  const sameEvent = sql`tool,case when tool='codex' or kind='turn' then key end,
      case when tool<>'codex' then happened end`;

  const happened = sql`coalesce(c.at,c.until,p.started_at)`;
  const place = placeInTime(sql, "copies", sql`happened`);

  return sql`(
      with copies as materialized (
        select c.kind,c.owner,c.session,c.event,c.key,c.at,c.until,c.details->>'trigger' as trigger,
        c.turn_model,c.tool_ms,c.turn_usage,p.tool,p.fork_seen_at,${happened} as happened,
          ${outcome} as outcome
        from history_activity c join retained_history_sessions p using(owner,session)
        where c.source='log' and c.kind=${kind} and c.reader>0 and ${readableBy(sql, reader, "p")}
          and (p.tool='codex' or ${holds(happened)})
      )
      select kind,owner,session,key,event,happened,trigger,at,until,turn_model,tool_ms,turn_usage,
        ${isFirstCopy(sql, sameEvent, place)} as original,
        first_value(outcome) over (partition by ${sameEvent}
          order by array_position(array['unknown','none'],outcome) nulls first,${place}) as outcome
      from copies
    )`;
}
