import { Effect } from "effect";
import { SqlClient } from "effect/sql";

import { chosenSessions, readableBy, visibleHistory } from "../visibleHistory.ts";
import { isFirstCopy, periodOf, placeInTime } from "./activityGroups.ts";

import type { Statement } from "effect/sql";

import type { CallsRead } from "@fleetfrog/protocol/domain/activityReport";

import type { HistoryReader } from "../visibleHistory.ts";

export function ranPrograms(sql: SqlClient.SqlClient, program: string | undefined) {
  return program === undefined
    ? sql`c.programs`
    : sql`array(select ran from unnest(c.programs) ran
        where ran=${program} or starts_with(ran,${`${program} `}))`;
}

type CallFilters = Omit<CallsRead, "count" | "by" | "split" | "order" | "limit">;

export const chosenCalls = Effect.fnUntraced(function* (
  reader: HistoryReader,
  read: CallFilters,
  considered: Statement.Fragment,
) {
  const sql = yield* SqlClient.SqlClient;
  const { tool, program, model } = read;
  const visible = yield* visibleHistory(reader, read.project ? [read.project] : undefined);
  const { localTime, holds, overlaps } = periodOf(sql, read);
  const sessions = sql.and([visible, overlaps, ...chosenSessions(sql, read)]);

  const everyCall = sql`select c.*,s.project,s.machine,s.tool as agent,s.numbering,
      ${sessions} as chosen,
      c.identity is null
        or ${isFirstCopy(sql, sql`c.identity`, sql`${placeInTime(sql, "s", sql`c.at`)},c.ordinal`)} as original
    from history_tool_calls c join retained_history_sessions s using(owner,session)
    where s.calls_prepared and ${readableBy(sql, reader, "s")} and ${considered}`;

  return {
    localTime,
    from: sql`(${everyCall}) c`,
    areChosen: sql.and([
      sql`c.original`,
      holds(sql`c.at`),
      sql`c.chosen`,
      ...(tool === undefined ? [] : [sql`c.tool=${tool}`]),
      ...(program === undefined ? [] : [sql`${ranPrograms(sql, program)}<>'{}'`]),
      ...(model === undefined ? [] : [sql`c.model is not distinct from ${model}::text`]),
    ]),
    uncounted: sql`(${sessions} and not s.calls_prepared)`,
  };
});
