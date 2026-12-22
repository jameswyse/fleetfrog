import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { SessionCounts, SessionList } from "@fleetfrog/protocol/domain/history";

import { countableMatches, newestFirst, readNewestMatches, startedAfter } from "./newestMatches.ts";
import { runSearch, matchedText } from "./searchText.ts";
import { isoTime, sessionHeader, visibleParent } from "./sessionHeader.ts";
import { visibleHistory } from "./visibleHistory.ts";

import type { Statement } from "effect/sql";

import type { HistoryRead } from "@fleetfrog/protocol/domain/history";

import type { HistoryReader } from "./visibleHistory.ts";

type Sessions = HistoryRead["Sessions"];
type Counts = HistoryRead["SessionCounts"];

const sessionsPerPage = 50;
const limit = sessionsPerPage + 1;
const recentlyActive = 5;

const decodeList = Schema.decodeUnknownEffect(SessionList.fields.sessions);
const decodeCounts = Schema.decodeUnknownEffect(SessionCounts);

export function listed(
  sql: SqlClient.SqlClient,
  reader: HistoryReader,
  { from, to, subagents }: Pick<Counts, "from" | "to" | "subagents">,
) {
  return sql.and([
    ...(from ? [sql`s.started_at>=${from}::timestamptz`] : []),
    ...(to ? [sql`s.started_at<${to}::timestamptz`] : []),
    ...(subagents === false
      ? [sql`(s.parent is null or ${visibleParent(sql, reader)} is null)`]
      : []),
  ]);
}

const selectSessions = Effect.fnUntraced(function* (
  reader: HistoryReader,
  {
    columns,
    from,
    order,
    most,
    match,
  }: Record<"columns" | "from" | "order" | "match", Statement.Fragment> & { readonly most: number },
) {
  const sql = yield* SqlClient.SqlClient;

  return yield* sql`with page as (
      select ${columns} from retained_history_sessions s ${from} order by ${order} limit ${most}
    )
    select s.session,s.project,s.tool,s.machine,s.events,s.events<s.target as incomplete,
      s.prompts,${sessionHeader(sql, reader)} ${match}
    from page s order by ${order}`.pipe(Effect.flatMap(decodeList));
});

const listSessions = Effect.fnUntraced(function* (
  reader: HistoryReader,
  visible: Statement.Fragment,
  { text, before }: Sessions,
) {
  const sql = yield* SqlClient.SqlClient;
  const remaining = before ? startedAfter(sql, before, sql`false`) : sql`true`;

  const list = (columns: Statement.Fragment, matching: Statement.Fragment, match = sql``) =>
    selectSessions(reader, {
      columns,
      from: sql`${matching} where ${visible} and ${remaining}`,
      order: newestFirst(sql),
      most: limit,
      match,
    });

  if (!text) {
    return yield* list(sql`s.*`, sql``);
  }

  const { offset, snippet } = matchedText(sql, text);

  const match = sql`,(select json_build_object(
      'ordinal',e.ordinal,'kind',e.kind,'offset',${offset},'snippet',${snippet})
    from history_events e where e.owner=s.owner and e.session=s.session
      and e.ordinal=s.first_match) as match`;

  return yield* readNewestMatches(
    {
      visible,
      text,
      remaining: { sessions: remaining, events: sql`true` },
      matchesPerSession: 1,
      limit,
    },
    (matches) =>
      list(
        sql`s.*,m.first_match`,
        sql`join (select session,min(ordinal) as first_match from ${matches} m(session,ordinal)
          group by session) m using(session)`,
        match,
      ),
  );
});

export const readSessions = Effect.fnUntraced(function* (reader: HistoryReader, input: Sessions) {
  const sql = yield* SqlClient.SqlClient;
  const { projects, machines, tools } = input;

  const visible = sql`${yield* visibleHistory(reader, projects)} and ${listed(sql, reader, input)}
    ${machines ? sql`and s.machine=any(${machines}::text[])` : sql``}
    ${tools ? sql`and s.tool=any(${tools}::text[])` : sql``}`;

  const list = listSessions(reader, visible, input);
  const found = yield* input.text ? runSearch(list) : list;
  const sessions = found.slice(0, sessionsPerPage);
  const last = sessions.at(-1);

  return {
    sessions,
    before: last && found.length === limit ? `${last.startedAt ?? ""}/${last.session}` : null,
  };
});

export const readRecentSessions = Effect.fnUntraced(function* (
  reader: HistoryReader,
  { project }: HistoryRead["RecentSessions"],
) {
  const sql = yield* SqlClient.SqlClient;
  const visible = yield* visibleHistory(reader, [project]);

  return yield* selectSessions(reader, {
    columns: sql`s.*`,
    from: sql`where ${visible} and ${listed(sql, reader, { subagents: false })}`,
    order: sql`s.active_at desc nulls last,s.session`,
    most: recentlyActive,
    match: sql``,
  });
});

const countSessions = Effect.fnUntraced(function* (
  visible: Statement.Fragment,
  matching: Statement.Fragment,
) {
  const sql = yield* SqlClient.SqlClient;

  return yield* sql`select project,machine,tool,count(*)::integer as sessions,
      ${isoTime(sql, sql`min(s.started_at)`)} as "startedAt",
      ${isoTime(sql, sql`max(s.active_at)`)} as "activeAt"
    from retained_history_sessions s where ${visible} ${matching}
    group by project,machine,tool order by project,machine,tool`.pipe(Effect.flatMap(decodeCounts));
});

const countMatches = Effect.fnUntraced(function* (visible: Statement.Fragment, text: string) {
  const sql = yield* SqlClient.SqlClient;
  const matches = yield* countableMatches(visible, text);

  return matches
    ? yield* countSessions(
        visible,
        sql`and s.session in (select session from ${matches} m(session,ordinal))`,
      )
    : null;
}, runSearch);

export const readSessionCounts = Effect.fnUntraced(function* (
  reader: HistoryReader,
  input: Counts,
) {
  const sql = yield* SqlClient.SqlClient;
  const visible = sql`${yield* visibleHistory(reader)} and ${listed(sql, reader, input)}`;

  return yield* input.text ? countMatches(visible, input.text) : countSessions(visible, sql``);
});
