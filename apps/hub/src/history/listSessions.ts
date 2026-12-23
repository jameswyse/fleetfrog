import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { historyPageSize, SessionCounts, SessionList } from "@fleetfrog/protocol/domain/history";

import { countableMatches, newestFirst, readNewestMatches, startedAfter } from "./newestMatches.ts";
import { openSession } from "./openSession.ts";
import { runSearch, matchedText } from "./searchText.ts";
import { isoTime, sessionHeader, startedCount } from "./sessionHeader.ts";
import { isMainSession, visibleHistory } from "./visibleHistory.ts";

import type { Statement } from "effect/sql";

import type { HistoryRead } from "@fleetfrog/protocol/domain/history";

import type { HistoryReader } from "./visibleHistory.ts";

type Sessions = HistoryRead["Sessions"];
type Counts = HistoryRead["SessionCounts"];

const recentlyActive = 5;

const decodeList = Schema.decodeUnknownEffect(SessionList.fields.sessions);
const decodeCounts = Schema.decodeUnknownEffect(SessionCounts);

function startedDuring(
  sql: SqlClient.SqlClient,
  { from, to }: Pick<Counts, "from" | "to">,
  session: string,
) {
  const startedAt = sql`${sql(session)}.started_at`;

  return sql`${from ? sql`and ${startedAt}>=${from}::timestamptz` : sql``}
    ${to ? sql`and ${startedAt}<${to}::timestamptz` : sql``}`;
}

const chosenSessions = Effect.fnUntraced(function* (
  reader: HistoryReader,
  { projects, machines, tools, ...during }: Sessions,
  session: string,
) {
  const sql = yield* SqlClient.SqlClient;

  return sql`${yield* visibleHistory(reader, projects, session)}
    ${startedDuring(sql, during, session)}
    ${machines ? sql`and ${sql(session)}.machine=any(${machines}::text[])` : sql``}
    ${tools ? sql`and ${sql(session)}.tool=any(${tools}::text[])` : sql``}`;
});

const beneath = Effect.fnUntraced(function* (reader: HistoryReader, input: Sessions) {
  const sql = yield* SqlClient.SqlClient;
  const { startedBy } = input;

  if (startedBy === undefined) {
    return sql``;
  }

  if (startedBy !== null) {
    yield* openSession(reader, startedBy);

    return sql`and s.starter=${startedBy}`;
  }

  return sql`and not exists(select 1 from retained_history_sessions p
    where p.session=s.starter and ${yield* chosenSessions(reader, input, "p")})`;
});

const selectSessions = Effect.fnUntraced(function* (
  reader: HistoryReader,
  {
    columns,
    from,
    order,
    most,
    counted,
    match,
  }: Record<"columns" | "from" | "order" | "counted", Statement.Fragment> & {
    readonly most: number;
    readonly match?: Statement.Fragment;
  },
) {
  const sql = yield* SqlClient.SqlClient;

  return yield* sql`with page as (
      select ${columns} from retained_history_sessions s ${from} order by ${order} limit ${most}
    )
    select s.session,s.project,s.tool,s.machine,s.events,s.events<s.target as incomplete,
      s.prompts,${sessionHeader(sql, reader)},${startedCount(sql, counted)} ${match ?? sql``}
    from page s order by ${order}`.pipe(Effect.flatMap(decodeList));
});

const listSessions = Effect.fnUntraced(function* (
  reader: HistoryReader,
  { visible, counted }: Record<"visible" | "counted", Statement.Fragment>,
  { text, before }: Sessions,
  most: number,
) {
  const sql = yield* SqlClient.SqlClient;
  const remaining = before ? startedAfter(sql, before, sql`false`) : sql`true`;

  const list = (columns: Statement.Fragment, matching: Statement.Fragment, match = sql``) =>
    selectSessions(reader, {
      columns,
      from: sql`${matching} where ${visible} and ${remaining}`,
      order: newestFirst(sql),
      most,
      counted,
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
      limit: most,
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
  const { limit = historyPageSize } = input;
  const visible = sql`${yield* chosenSessions(reader, input, "s")} ${yield* beneath(reader, input)}`;

  const counted = yield* chosenSessions(reader, input, "c");
  const list = listSessions(reader, { visible, counted }, input, limit + 1);
  const found = yield* input.text ? runSearch(list) : list;
  const sessions = found.slice(0, limit);
  const last = sessions.at(-1);

  return {
    sessions,
    before: last && found.length > limit ? `${last.startedAt ?? ""}/${last.session}` : null,
  };
});

export const readRecentSessions = Effect.fnUntraced(function* (
  reader: HistoryReader,
  { project }: HistoryRead["RecentSessions"],
) {
  const sql = yield* SqlClient.SqlClient;
  const input: Sessions = { projects: [project] };
  const visible = yield* chosenSessions(reader, input, "s");

  return yield* selectSessions(reader, {
    columns: sql`s.*`,
    from: sql`where ${visible} and ${isMainSession(sql, reader)}`,
    order: sql`s.active_at desc nulls last,s.session`,
    most: recentlyActive,
    counted: yield* chosenSessions(reader, input, "c"),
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
  const visible = sql`${yield* visibleHistory(reader)} ${startedDuring(sql, input, "s")}`;

  return yield* input.text ? countMatches(visible, input.text) : countSessions(visible, sql``);
});
