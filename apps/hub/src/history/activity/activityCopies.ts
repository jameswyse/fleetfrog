import { readableBy, type HistoryReader } from "../visibleHistory.ts";
import { isFirstCopy, placeInTime, type periodOf } from "./activityGroups.ts";

import type { SqlClient, Statement } from "effect/sql";

export function activityCopies(
  sql: SqlClient.SqlClient,
  reader: HistoryReader,
  kind: "turn" | "compaction",
  outcome: Statement.Fragment,
  holds: ReturnType<typeof periodOf>["holds"],
  sessions: Statement.Fragment,
) {
  const sameEvent = sql`tool,case when tool='codex' or kind='turn' then key end,
      case when tool<>'codex' then happened end`;

  const happened = sql`coalesce(c.at,c.until,s.started_at)`;
  const place = placeInTime(sql, "copies", sql`happened`);

  const logged = sql`c.source='log' and c.kind=${kind} and c.reader>0`;
  const copiesKeepKey = kind === "turn" ? sql`true` : sql`s.tool='codex'`;

  return sql`(
      with matching as materialized (
        select c.key from history_activity c join retained_history_sessions s using(owner,session)
        where ${logged} and ${copiesKeepKey} and ${sessions} and ${holds(happened)}
      ), copies as materialized (
        select c.kind,c.owner,c.session,c.event,c.key,c.at,c.until,c.details->>'trigger' as trigger,
        c.turn_model,c.tool_ms,c.turn_usage,s.tool,s.fork_seen_at,${happened} as happened,
          ${outcome} as outcome
        from history_activity c join retained_history_sessions s using(owner,session)
        where ${logged} and ${readableBy(sql, reader, "s")}
          and (not (${copiesKeepKey}) or c.key in (select key from matching))
          and (s.tool='codex' or ${holds(happened)})
      )
      select kind,owner,session,key,event,happened,trigger,at,until,turn_model,tool_ms,turn_usage,
        ${isFirstCopy(sql, sameEvent, place)} as original,
        first_value(outcome) over (partition by ${sameEvent}
          order by array_position(array['unknown','none'],outcome) nulls first,${place}) as outcome
      from copies
    )`;
}
