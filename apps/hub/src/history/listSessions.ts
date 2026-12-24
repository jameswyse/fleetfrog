import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { historyPageSize, SessionCounts, SessionList } from "@fleetfrog/protocol/domain/history";

import {
  conversationSessions,
  firstCopy,
  isEarlierCopy,
  latestCopy,
  noLaterCopyMatches,
} from "./copies/conversationCopies.ts";
import {
  countableMatches,
  findNewestMatches,
  matchRows,
  newestFirst,
  startedAfter,
} from "./newestMatches.ts";
import { openSession } from "./openSession.ts";
import { saidBy, saidByAnyone } from "./saidBy.ts";
import { matchedText, runSearch, withoutWorkers } from "./searchText.ts";
import { isoTime, sessionHeader, startedCount } from "./sessionHeader.ts";
import { isMainSession, readableBy, visibleHistory } from "./visibleHistory.ts";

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

    return sql`and s.starter=any((
      select ${conversationSessions(sql, reader, "x")} from retained_history_sessions x
      where x.session=${startedBy} and ${readableBy(sql, reader, "x")}
    )::uuid[])`;
  }

  const listed = yield* chosenSessions(reader, input, "p");

  return sql`and not exists(select 1 from retained_history_sessions p
      where p.session=s.starter and ${listed} and not ${isEarlierCopy(sql, reader, "p")})
    and not exists(select 1 from retained_history_sessions k
      join retained_history_sessions p on p.session=k.copy_of
      where k.session=s.starter and ${readableBy(sql, reader, "k")} and ${listed})`;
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
      s.prompts,${firstCopy(sql, reader, "s")} as conversation,
      ${latestCopy(sql, reader, "s")} as latest,
      ${sessionHeader(sql, reader)},${startedCount(sql, reader, counted)} ${match ?? sql``}
    from page s order by ${order}`.pipe(Effect.flatMap(decodeList));
});

const listSessions = Effect.fnUntraced(function* (
  reader: HistoryReader,
  { visible, counted }: Record<"visible" | "counted", Statement.Fragment>,
  { text, saidBy: speaker, before }: Sessions,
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
    return { found: yield* list(sql`s.*`, sql``), stoppedAfter: null };
  }

  const { offset, snippet } = matchedText(sql, text);
  const said = speaker ? saidBy(sql, reader, speaker, text) : saidByAnyone(sql);

  const match = sql`,(select json_build_object(
      'ordinal',e.ordinal,'kind',e.kind,'offset',e.skipped+${offset},'snippet',${snippet})
    from ${said.recorded} e where e.owner=s.owner and e.session=s.session
      and e.ordinal=s.first_match) as match`;

  const { matches, stoppedAfter } = yield* findNewestMatches({
    visible: sql`${visible} and ${said.sessions}`,
    text,
    isEarlierCopy: isEarlierCopy(sql, reader, "s"),
    shownFromEarlierCopy: noLaterCopyMatches(sql, reader, text, said),
    remaining: { sessions: remaining, events: said.events("e") },
    matchesPerSession: 1,
    limit: most,
  });

  const found = yield* list(
    sql`s.*,m.first_match`,
    sql`join ${said.among(matchRows(sql, matches))} m(session,first_match) using(session)`,
    match,
  ).pipe(withoutWorkers);

  return { found, stoppedAfter };
});

export const readSessions = Effect.fnUntraced(function* (reader: HistoryReader, input: Sessions) {
  const sql = yield* SqlClient.SqlClient;
  const { limit = historyPageSize } = input;

  const visible = sql`${yield* chosenSessions(reader, input, "s")} ${yield* beneath(reader, input)}
    ${input.text ? sql`` : sql`and not ${isEarlierCopy(sql, reader, "s")}`}`;

  const counted = yield* chosenSessions(reader, input, "c");
  const list = listSessions(reader, { visible, counted }, input, limit + 1);
  const { found, stoppedAfter } = yield* input.text ? runSearch(list) : list;
  const sessions = found.slice(0, limit);
  const last = found.length > limit ? sessions.at(-1) : stoppedAfter;

  return {
    sessions,
    before: last ? `${last.startedAt ?? ""}/${last.session}` : null,
    ...(stoppedAfter && { searchedTo: stoppedAfter.startedAt }),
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
    from: sql`where ${visible} and ${isMainSession(sql, reader)}
      and not ${isEarlierCopy(sql, reader, "s")}`,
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

const countMatches = Effect.fnUntraced(function* (
  reader: HistoryReader,
  visible: Statement.Fragment,
  text: string,
) {
  const sql = yield* SqlClient.SqlClient;

  const matches = yield* countableMatches({
    visible,
    text,
    isEarlierCopy: isEarlierCopy(sql, reader, "s"),
    shownFromEarlierCopy: noLaterCopyMatches(sql, reader, text, saidByAnyone(sql)),
  });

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

  return yield* input.text
    ? countMatches(reader, visible, input.text)
    : countSessions(visible, sql`and not ${isEarlierCopy(sql, reader, "s")}`);
});
