import { Effect } from "effect";
import { SqlClient } from "effect/sql";

import { HistoryTool } from "@fleetfrog/protocol/domain/history";

import { chosenSessions, readableBy, visibleHistory } from "../visibleHistory.ts";
import { activityFormats } from "./activityFormats.ts";
import { periodOf, placeInTime } from "./activityGroups.ts";

import type { Statement } from "effect/sql";

import type { CallsRead } from "@fleetfrog/protocol/domain/activityReport";

import type { HistoryReader } from "../visibleHistory.ts";

export function ranPrograms(sql: SqlClient.SqlClient, program: string | undefined) {
  return program === undefined
    ? sql`c.programs`
    : sql`array(select ran from unnest(c.programs) ran
        where ran=${program} or starts_with(ran,${`${program} `}))`;
}

const copiesWithoutTime = HistoryTool.literals.filter(
  (agent) => activityFormats[agent].copiedCallsKeep === "id",
);

type CallFilters = Omit<CallsRead, "count" | "by" | "split" | "order" | "limit">;

export const chosenCalls = Effect.fnUntraced(function* (
  reader: HistoryReader,
  read: CallFilters,
  considered: Statement.Fragment,
  source: "history_tool_calls" | "history_skill_loads" = "history_tool_calls",
) {
  const sql = yield* SqlClient.SqlClient;
  const { tool, program, model } = read;

  const visible = yield* visibleHistory(reader, read.project ? [read.project] : undefined);

  const { localTime, holds, overlaps } = periodOf(sql, read);
  const inPeriod = source === "history_skill_loads" ? sql`true` : overlaps;
  const sessions = sql.and([visible, inPeriod, ...chosenSessions(sql, read)]);

  const available = sql`(s.calls_prepared or s.session in (
      select h.session from history_sessions h where h.owner=${reader.owner}
        and h.previous_activity_events>0 and starts_with(h.calls_prepared_from,h.chain || '/')
    ))`;

  const skill = source === "history_skill_loads" ? sql`c.skill,` : sql``;

  const identity = sql`c.identity,${skill}case when c.identity is null then c.session end,
      case when c.identity is null then c.ordinal end`;

  const everyCall = sql`select distinct on (${identity}) c.*,s.project,s.machine,s.tool as agent,
      s.numbering,${sessions} as chosen
    from ${sql(source)} c join retained_history_sessions s using(owner,session)
    where ${available} and ${readableBy(sql, reader, "s")} and ${considered}
      and (s.tool=any(${copiesWithoutTime}::text[]) or ${holds(sql`c.at`)})
    order by ${identity},${placeInTime(sql, "s", sql`c.at`)},c.ordinal`;

  return {
    localTime,
    from: sql`(${everyCall}) c`,
    areChosen: sql.and([
      holds(sql`c.at`),
      sql`c.chosen`,
      ...(tool === undefined ? [] : [sql`c.tool=${tool}`]),
      ...(program === undefined ? [] : [sql`${ranPrograms(sql, program)}<>'{}'`]),
      ...(model === undefined ? [] : [sql`c.model is not distinct from ${model}::text`]),
    ]),
    uncounted: sql`(${sessions} and not ${available})`,
  };
});
