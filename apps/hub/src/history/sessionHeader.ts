import { conversationSessions, isEarlierCopy } from "./copies/conversationCopies.ts";
import { excerptLength } from "./sessionSummary.ts";
import { canSeePlace, readableBy } from "./visibleHistory.ts";

import type { SqlClient, Statement } from "effect/sql";

import type { HistoryReader } from "./visibleHistory.ts";

export function isoTime(sql: SqlClient.SqlClient, time: Statement.Fragment) {
  return sql`to_char(${time} at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;
}

export function recordedAt(sql: SqlClient.SqlClient, event: string) {
  const at = sql`${sql(event)}.details::json->>'at'`;

  return sql`case when pg_input_is_valid(${at},'timestamptz') then (${at})::timestamptz end`;
}

const wrappedOpening = "^\\s*(<|# AGENTS|# Context from my IDE)";
const wrappedSample = 262_144;
const promptSample = 8 * excerptLength;

export function promptBody(sql: SqlClient.SqlClient, length = promptSample) {
  return sql`left(body,case when body ~ ${wrappedOpening} then ${wrappedSample}::integer
    else ${length}::integer end)`;
}

export function startedBy(sql: SqlClient.SqlClient, reader: HistoryReader) {
  return sql`case when s.starter is not null or s.sender is not null then (
    select json_build_object('kind',case when s.parent is null then 'app' else 'subagent' end,
      'session',p.session,'title',p.title)
    from (select s.starter) known left join retained_history_sessions p
      on p.session=known.starter and ${readableBy(sql, reader, "p")}
    where p.session is not null or s.sender is not null or s.parent is not null
  ) end as "startedBy"`;
}

function countSessions(sql: SqlClient.SqlClient, counted: Statement.Fragment) {
  return sql`lateral (
    select count(*)::integer as started,
      coalesce(array_agg(distinct c.tool order by c.tool),'{}') as "startedTools"
    from retained_history_sessions c where ${counted}
  ) started_sessions`;
}

export function startedSessions(sql: SqlClient.SqlClient, reader: HistoryReader) {
  return countSessions(
    sql,
    sql`c.starter=any(${conversationSessions(sql, reader, "s")})
      and ${readableBy(sql, reader, "c")} and not ${isEarlierCopy(sql, reader, "c")}`,
  );
}

export function sessionsListedUnder(
  sql: SqlClient.SqlClient,
  reader: HistoryReader,
  counted: Statement.Fragment,
) {
  return countSessions(
    sql,
    sql`c.listed_under=any(${conversationSessions(sql, reader, "s")})
      and ${canSeePlace(sql, reader, "c")} and ${counted}`,
  );
}

export function sessionHeader(sql: SqlClient.SqlClient, reader: HistoryReader) {
  return sql`${isoTime(sql, sql`s.started_at`)} as "startedAt",
    ${isoTime(sql, sql`s.active_at`)} as "activeAt",s.folder,s.title,s.reply,s.subagent,
    ${startedBy(sql, reader)}`;
}
