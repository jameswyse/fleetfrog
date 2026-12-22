import { readableBy } from "./visibleHistory.ts";

import type { SqlClient, Statement } from "effect/sql";

import type { HistoryReader } from "./visibleHistory.ts";

export function isoTime(sql: SqlClient.SqlClient, time: Statement.Fragment) {
  return sql`to_char(${time} at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;
}

export function visibleParent(sql: SqlClient.SqlClient, reader: HistoryReader) {
  return sql`(select p.session from retained_history_sessions p
    where p.session=s.parent and ${readableBy(sql, reader, "p")})`;
}

export function sessionHeader(sql: SqlClient.SqlClient, reader: HistoryReader) {
  return sql`${isoTime(sql, sql`s.started_at`)} as "startedAt",
    ${isoTime(sql, sql`s.active_at`)} as "activeAt",s.folder,s.title,s.reply,s.subagent,
    ${visibleParent(sql, reader)} as parent`;
}
