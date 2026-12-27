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

  const available = sql`(s.calls_prepared or exists(
      select 1 from history_sessions h where h.owner=s.owner and h.session=s.session
        and h.previous_activity_events>0 and starts_with(h.calls_prepared_from,h.chain || '/')
    ))`;

  const readable = sql`select c.*,s.project,s.machine,s.tool as agent,s.fork_seen_at,
      s.numbering,${sessions} as chosen
    from ${sql(source)} c join retained_history_sessions s using(owner,session)
    where ${available} and ${readableBy(sql, reader, "s")} and ${considered}`;

  const possibleOriginal = sql`(c.agent=any(${copiesWithoutTime}::text[]) or ${holds(sql`c.at`)})`;
  const originals = sql`select * from (${readable}) c where ${possibleOriginal}`;

  const position = (alias: string) =>
    sql`${placeInTime(sql, alias, sql`${sql(alias)}.at`)},${sql(alias)}.ordinal`;

  const skillIdentity = sql`c.identity,c.skill,case when c.identity is null then c.session end,
      case when c.identity is null then c.ordinal end`;

  const everyCall =
    source === "history_skill_loads"
      ? sql`select distinct on (${skillIdentity}) c.* from (${originals}) c
        order by ${skillIdentity},${position("c")}`
      : sql`select c.* from (${readable}) c where not exists (
        select 1 from (${originals}) earlier
        where earlier.identity=c.identity
          and (earlier.session,earlier.ordinal)<>(c.session,c.ordinal)
          and (${position("earlier")})<(${position("c")})
      )`;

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
