import { conversationSessions, isEarlierCopy } from "./copies/conversationCopies.ts";
import { excerptLength } from "./sessionSummary.ts";
import { readableBy } from "./visibleHistory.ts";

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

export function promptBody(sql: SqlClient.SqlClient) {
  return sql`left(body,case when body ~ ${wrappedOpening} then ${wrappedSample}::integer
    else ${promptSample}::integer end)`;
}

export function startedBy(sql: SqlClient.SqlClient, reader: HistoryReader) {
  return sql`case when s.parent is not null or s.sender is not null then (
    select json_build_object('kind',case when s.parent is null then 'app' else 'subagent' end,
      'session',p.session,'title',p.title)
    from (select s.starter) known left join retained_history_sessions p
      on p.session=known.starter and ${readableBy(sql, reader, "p")}
  ) end as "startedBy"`;
}

export function startedSessions(
  sql: SqlClient.SqlClient,
  reader: HistoryReader,
  counted: Statement.Fragment = sql`${readableBy(sql, reader, "c")} and not ${isEarlierCopy(sql, reader, "c")}`,
) {
  return sql`lateral (
    select count(*)::integer as started,
      coalesce(array_agg(distinct c.tool order by c.tool),'{}') as "startedTools"
    from retained_history_sessions c
    where c.starter=any(${conversationSessions(sql, reader, "s")}) and ${counted}
  ) started_sessions`;
}

export function sessionHeader(sql: SqlClient.SqlClient, reader: HistoryReader) {
  return sql`${isoTime(sql, sql`s.started_at`)} as "startedAt",
    ${isoTime(sql, sql`s.active_at`)} as "activeAt",s.folder,s.title,s.reply,s.subagent,
    ${startedBy(sql, reader)}`;
}
