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
  listedAfter,
  matchRows,
  newestFirst,
} from "./newestMatches.ts";
import { openSession } from "./openSession.ts";
import { saidBy, saidByAnyone } from "./saidBy.ts";
import { matchedText, runSearch, withoutWorkers } from "./searchText.ts";
import { isoTime, sessionHeader, startedSessions } from "./sessionHeader.ts";
import { isMainSession, readableBy, visibleHistory } from "./visibleHistory.ts";

import type { Statement } from "effect/sql";

import type { HistoryRead } from "@fleetfrog/protocol/domain/history";

import type { HistoryReader } from "./visibleHistory.ts";

type Sessions = HistoryRead["Sessions"];
type Counts = HistoryRead["SessionCounts"];

const recentlyActive = 5;

const decodeList = Schema.decodeUnknownEffect(SessionList.fields.sessions);
const decodeCounts = Schema.decodeUnknownEffect(SessionCounts);

function during(
  sql: SqlClient.SqlClient,
  { from, to, activeFrom, activeTo }: Counts,
  session: string,
) {
  const startedAt = sql`${sql(session)}.started_at`;
  const activeAt = sql`${sql(session)}.active_at`;

  return sql`${from ? sql`and ${startedAt}>=${from}::timestamptz` : sql``}
    ${to ? sql`and ${startedAt}<${to}::timestamptz` : sql``}
    ${activeFrom ? sql`and ${activeAt}>=${activeFrom}::timestamptz` : sql``}
    ${activeTo ? sql`and ${startedAt}<${activeTo}::timestamptz` : sql``}`;
}

const chosenSessions = Effect.fnUntraced(function* (
  reader: HistoryReader,
  { projects, machines, tools, ...dates }: Sessions,
  session: string,
) {
  const sql = yield* SqlClient.SqlClient;

  return sql`${yield* visibleHistory(reader, projects, session)}
    ${during(sql, dates, session)}
    ${machines ? sql`and ${sql(session)}.machine=any(${machines}::text[])` : sql``}
    ${tools ? sql`and ${sql(session)}.tool=any(${tools}::text[])` : sql``}`;
});

const beneath = Effect.fnUntraced(function* (
  reader: HistoryReader,
  input: Sessions,
  session: string,
) {
  const sql = yield* SqlClient.SqlClient;
  const starter = sql`${sql(session)}.starter`;
  const { startedBy } = input;

  if (startedBy === undefined) {
    return sql``;
  }

  if (startedBy !== null) {
    yield* openSession(reader, startedBy);

    return sql`and ${starter}=any((
      select ${conversationSessions(sql, reader, "x")} from retained_history_sessions x
      where x.session=${startedBy} and ${readableBy(sql, reader, "x")}
    )::uuid[])`;
  }

  const listed = yield* chosenSessions(reader, input, "p");

  return sql`and not exists(select 1 from retained_history_sessions p
      where p.session=${starter} and ${listed} and not ${isEarlierCopy(sql, reader, "p")})
    and not exists(select 1 from retained_history_sessions k
      join retained_history_sessions p on p.session=k.copy_of
      where k.session=${starter} and ${readableBy(sql, reader, "k")} and ${listed})`;
});

const listedSessions = Effect.fnUntraced(function* (
  reader: HistoryReader,
  input: Sessions,
  session: string,
) {
  const sql = yield* SqlClient.SqlClient;

  return sql`${yield* chosenSessions(reader, input, session)} ${yield* beneath(reader, input, session)}`;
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
    select s.session,s.project,s.tool,s.machine,s.events,s.numbering,s.events<s.target as incomplete,
      s.prompts,s.worked::double precision as worked,${firstCopy(sql, reader, "s")} as conversation,
      ${latestCopy(sql, reader, "s")} as latest,
      ${sessionHeader(sql, reader)},started_sessions.* ${match ?? sql``}
    from page s cross join ${startedSessions(sql, reader, counted)} order by ${order}`.pipe(
    Effect.map((rows) =>
      rows.map(({ match: found, ...row }) => (found ? { ...row, match: found } : row)),
    ),
    Effect.flatMap(decodeList),
  );
});

const listSessions = Effect.fnUntraced(function* (
  reader: HistoryReader,
  {
    visible,
    counted,
    latestListed,
  }: Record<"visible" | "counted" | "latestListed", Statement.Fragment>,
  { text, saidBy: speaker, before, order = "started" }: Sessions,
  most: number,
) {
  const sql = yield* SqlClient.SqlClient;
  const remaining = before ? listedAfter(sql, { before, order }, sql`false`) : sql`true`;

  const list = (columns: Statement.Fragment, matching: Statement.Fragment, match = sql``) =>
    selectSessions(reader, {
      columns,
      from: sql`${matching} where ${visible} and ${remaining}`,
      order: newestFirst(sql, order),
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
    owner: reader.owner,
    visible: sql`${visible} and ${said.sessions}`,
    text,
    titles: said.titles,
    isEarlierCopy: isEarlierCopy(sql, reader, "s"),
    shownFromEarlierCopy: noLaterCopyMatches(sql, reader, { text, said, latestListed }),
    order,
    remaining: { sessions: remaining, events: said.events("e") },
    matchesPerSession: 1,
    limit: most,
  });

  const found = yield* list(
    sql`s.*,m.first_match`,
    sql`join ${said.among(matchRows(sql, reader.owner, matches))} m(session,first_match) using(session)`,
    match,
  ).pipe(withoutWorkers);

  return { found, stoppedAfter };
});

export const readSessions = Effect.fnUntraced(function* (reader: HistoryReader, input: Sessions) {
  const sql = yield* SqlClient.SqlClient;
  const { limit = historyPageSize, order } = input;

  const visible = sql`${yield* listedSessions(reader, input, "s")}
    ${input.text ? sql`` : sql`and not ${isEarlierCopy(sql, reader, "s")}`}`;

  const counted = yield* chosenSessions(reader, input, "c");
  const latestListed = yield* listedSessions(reader, input, "latest");
  const list = listSessions(reader, { visible, counted, latestListed }, input, limit + 1);
  const { found, stoppedAfter } = yield* input.text ? runSearch(list) : list;
  const sessions = found.slice(0, limit);
  const final = sessions.at(-1);

  const last =
    final && found.length > limit
      ? { session: final.session, at: order === "active" ? final.activeAt : final.startedAt }
      : stoppedAfter;

  return {
    sessions,
    before: last ? `${last.at ?? ""}/${last.session}` : null,
    ...(stoppedAfter && { searchedTo: stoppedAfter.at }),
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
    order: newestFirst(sql, "active"),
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
  { visible, latestListed }: Record<"visible" | "latestListed", Statement.Fragment>,
  text: string,
) {
  const sql = yield* SqlClient.SqlClient;
  const said = saidByAnyone(sql);

  const matches = yield* countableMatches({
    owner: reader.owner,
    visible,
    text,
    titles: true,
    isEarlierCopy: isEarlierCopy(sql, reader, "s"),
    shownFromEarlierCopy: noLaterCopyMatches(sql, reader, { text, said, latestListed }),
  });

  return matches
    ? yield* countSessions(
        visible,
        sql`and s.session in (select session from ${matches} m(session,ordinal))`,
      ).pipe(withoutWorkers)
    : null;
}, runSearch);

export const readSessionCounts = Effect.fnUntraced(function* (
  reader: HistoryReader,
  input: Counts,
) {
  const sql = yield* SqlClient.SqlClient;
  const visible = yield* chosenSessions(reader, input, "s");
  const latestListed = yield* chosenSessions(reader, input, "latest");

  return yield* input.text
    ? countMatches(reader, { visible, latestListed }, input.text)
    : countSessions(visible, sql`and not ${isEarlierCopy(sql, reader, "s")}`);
});
