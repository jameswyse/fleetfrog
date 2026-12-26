import { Effect } from "effect";
import { SqlClient } from "effect/sql";

import { chosenSessions, readableBy, visibleHistory } from "../visibleHistory.ts";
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

  const onlyCall = sql`not exists(
    select 1 from history_tool_calls other where other.identity=c.identity offset 1
  )`;

  const earlierCall = sql`exists(
    select 1 from readable earlier
    where earlier.identity=c.identity
      and (${placeInTime(sql, "earlier", sql`earlier.at`)},earlier.ordinal)
        < (${placeInTime(sql, "c", sql`c.at`)},c.ordinal)
  )`;

  const originals = sql`with readable as not materialized (
      select c.*,s.project,s.machine,s.tool as agent,s.numbering,s.fork_seen_at,${sessions} as chosen
      from history_tool_calls c join retained_history_sessions s using(owner,session)
      where s.calls_prepared and ${readableBy(sql, reader, "s")} and ${considered}
    )
    select c.* from (
      select * from readable c where c.chosen and ${holds(sql`c.at`)}
      order by c.identity
    ) c
    where c.identity is null or ${onlyCall} or not ${earlierCall}`;

  return {
    localTime,
    from: sql`(${originals}) c`,
    areChosen: sql.and([
      ...(tool === undefined ? [] : [sql`c.tool=${tool}`]),
      ...(program === undefined ? [] : [sql`${ranPrograms(sql, program)}<>'{}'`]),
      ...(model === undefined ? [] : [sql`c.model is not distinct from ${model}::text`]),
    ]),
    uncounted: sql`(${sessions} and not s.calls_prepared)`,
  };
});
