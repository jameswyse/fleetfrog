import { Array, Effect, Predicate, Schema } from "effect";
import { SqlClient } from "effect/sql";

import {
  SearchResults,
  SessionMatches,
  SessionPage,
  eventsPerWindow,
  historyPageSize,
  mostSessionMatches,
  windowSize,
} from "@fleetfrog/protocol/domain/history";

import { callFailures } from "./activity/callFailures.ts";
import { readCompactions } from "./activity/readCompactions.ts";
import { inNoLaterCopy, isEarlierCopy, latestCopy } from "./copies/conversationCopies.ts";
import { executorCalls, executorResult } from "./executorCalls.ts";
import { findNewestMatches, listedAfter, matchRows, newestFirst } from "./newestMatches.ts";
import { openSession } from "./openSession.ts";
import { saidBy, saidByAnyone } from "./saidBy.ts";
import {
  firstTerm,
  searchPage,
  separateWords,
  type SearchTerms,
  containsText,
  inSessions,
  matchedText,
  runSearch,
} from "./searchText.ts";
import { isoTime, recordedAt, startedBy } from "./sessionHeader.ts";
import { sessionUsage } from "./sessionUsage.ts";
import { toolCounterparts } from "./toolCounterparts.ts";
import { visibleHistory } from "./visibleHistory.ts";

import type { Statement } from "effect/sql";

import type { HistoryRead, ToolCall } from "@fleetfrog/protocol/domain/history";

import type { HistoryReader } from "./visibleHistory.ts";

const eventsPerPage = 50;
const lastOrdinal = 2_147_483_647;

const decodeHits = Schema.decodeUnknownEffect(SearchResults.fields.hits);

const decodeMatches = Schema.decodeUnknownEffect(SessionMatches);

const decodePage = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      ...SessionPage.fields.events.value.fields,
      resultBody: Schema.optionalKey(Schema.NullOr(Schema.String)),
    }),
  ),
);

export const searchHistory = Effect.fnUntraced(function* (
  reader: HistoryReader,
  {
    text: phrase,
    saidBy: speaker,
    project,
    session,
    from,
    to,
    order,
    before,
    limit = historyPageSize,
  }: HistoryRead["Search"],
) {
  const sql = yield* SqlClient.SqlClient;

  if (session) {
    yield* openSession(reader, session);
  }

  const readable = yield* visibleHistory(reader, project === undefined ? project : [project]);

  const between = (first: Statement.Fragment, last: Statement.Fragment) =>
    sql.and([
      ...(from === undefined ? [] : [sql`${last}>=${from}::timestamptz`]),
      ...(to === undefined ? [] : [sql`${first}<${to}::timestamptz`]),
    ]);

  const at = recordedAt(sql, "e");
  const saidThen = sql`coalesce(${between(at, at)},true)`;

  const find = Effect.fnUntraced(function* (text: SearchTerms, cursor: string | undefined) {
    const [, resumed, passed] = cursor?.split("/") ?? [];

    const sessions = cursor
      ? listedAfter(sql, { before: cursor, order: "started" }, sql`true`)
      : sql`true`;

    const [following, direction] =
      session && order === "newest" ? [sql`<`, sql`desc`] : [sql`>`, sql`asc`];

    const unread = (ordinal: Statement.Fragment) =>
      cursor
        ? sql`(s.session<>${resumed}::uuid or ${ordinal}${following}${passed}::bigint)`
        : sql`true`;

    const said = speaker ? saidBy(sql, reader, speaker, text) : saidByAnyone(sql);
    const { offset, snippet } = matchedText(sql, firstTerm(text));

    const visible = sql`${readable}
    and ${said.sessions} and ${between(sql`s.started_at`, sql`s.active_at`)} ${session ? sql`and s.session=${session}` : sql``}`;

    const readHits = (matches: Statement.Fragment) =>
      sql`with page as (
      select * from (
        select s.owner,s.session,s.started_at,s.project,s.machine,s.tool,s.events,s.target,s.ended_short,
          s.parent,s.sender,s.starter,s.copy_of,s.numbering,m.ordinal
        from retained_history_sessions s join ${said.among(matches)} m(session,ordinal) using(session)
        where ${visible} and ${sessions} and ${unread(sql`m.ordinal`)} offset 0
      ) s order by ${newestFirst(sql, "started")},s.ordinal ${direction} limit ${limit + 1}
    )
    select s.project,s.machine,s.tool,s.session,s.numbering,s.ordinal,e.kind,
      (select h.title from retained_history_sessions h
        where h.owner=s.owner and h.session=s.session) as title,
      e.skipped+${offset} as "offset",
      ${snippet} as snippet,
      ${Predicate.isString(text) ? sql`` : sql`${text.anchor}::text as word,`}
      s.events<s.target as incomplete,s.ended_short as "endedShort",${startedBy(sql, reader)},
      ${latestCopy(sql, reader, "s")} as latest,${isoTime(sql, sql`s.started_at`)} as "startedAt",
      e.details::json->>'at' as at
    from page s join ${said.recorded} e using(owner,session,ordinal)
    order by ${newestFirst(sql, "started")},s.ordinal ${direction}`.pipe(
        Effect.flatMap(decodeHits),
      );

    if (session) {
      const hits = yield* readHits(sql`(select e.session,e.ordinal from history_events e
        where e.owner=${reader.owner} and ${inSessions(sql, [session], text)} and ${containsText(sql, text)}
          and ${saidThen})`);

      return { found: hits, stoppedAfter: null };
    }

    const { matches, stoppedAfter } = yield* findNewestMatches({
      owner: reader.owner,
      visible,
      text,
      titles: false,
      isEarlierCopy: isEarlierCopy(sql, reader, "s"),
      shownFromEarlierCopy: inNoLaterCopy(sql, reader),
      order: "started",
      remaining: {
        sessions,
        events: sql`${unread(sql`e.ordinal`)} and ${saidThen} and ${said.events("e")}`,
      },
      matchesPerSession: limit + 1,
      limit: limit + 1,
    });

    return { found: yield* readHits(matchRows(sql, reader.owner, matches)), stoppedAfter };
  });

  const { found, stoppedAfter, suffix } = yield* searchPage(phrase, before, find).pipe(runSearch);
  const hits = found.slice(0, limit);

  const last =
    found.length > limit
      ? hits.at(-1)
      : stoppedAfter && {
          startedAt: stoppedAfter.at,
          session: stoppedAfter.session,
          ordinal: lastOrdinal,
        };

  return {
    hits,
    before: last ? `${last.startedAt ?? ""}/${last.session}/${last.ordinal}${suffix}` : null,
    ...(stoppedAfter && { searchedTo: stoppedAfter.at }),
  };
});

export const findMatches = Effect.fnUntraced(function* (
  reader: HistoryReader,
  { session, text }: HistoryRead["SessionMatches"],
) {
  const sql = yield* SqlClient.SqlClient;

  const folded = (value: Statement.Fragment) =>
    sql`lower(translate(${value},'İ','i') collate pg_c_utf8)`;

  const visible = yield* visibleHistory(reader);

  const matching = (terms: SearchTerms) => sql`(
      select e.ordinal,e.body from (
        select s.owner,s.session from retained_history_sessions s
        where ${visible} and s.session=${session} offset 0
      ) s cross join lateral (
        select e.ordinal,e.body from history_events e
        where e.owner=s.owner and ${inSessions(sql, [session], terms)}
          and ${containsText(sql, terms)} offset 0
      ) e order by e.ordinal offset 0
    ) e`;

  const phrase = sql`${text}::text`;

  const exact = yield* sql`select e.ordinal,m."offset" from ${matching(text)} cross join lateral (
      select before.part,count(*) over () as parts,
        (sum(length(before.text)+length(${phrase})) over (order by before.part)
          -length(${phrase}))::integer as "offset"
      from unnest(string_to_array(${folded(sql`e.body`)},${folded(phrase)}))
        with ordinality before(text,part)
    ) m where m.part<m.parts
    order by e.ordinal,m.part limit ${mostSessionMatches}`.pipe(
    Effect.flatMap(decodeMatches),
    runSearch,
  );

  const terms = exact.length === 0 && separateWords(text);

  if (!terms) {
    return exact;
  }

  const { offset } = matchedText(sql, terms.anchor);

  return yield* sql`select e.ordinal,${offset} as "offset",length(${terms.anchor}::text) as length
    from ${matching(terms)} order by e.ordinal limit ${mostSessionMatches}`.pipe(
    Effect.flatMap(decodeMatches),
    runSearch,
  );
});

export const readSession = Effect.fnUntraced(function* (
  reader: HistoryReader,
  input: HistoryRead["Session"],
) {
  const { owner } = reader;
  const sql = yield* SqlClient.SqlClient;
  const session = yield* openSession(reader, input.session);

  const from = input.from ?? 0;
  const window = input.window;

  const rows = yield* (
    window
      ? sql`select ordinal,coalesce(length(body),0) as length,details::jsonb ||
        case when body is null then '{}'::jsonb else jsonb_build_object('body',
          substring(body from case when ordinal=${window.ordinal}
            then ${window.offset + 1}::integer else 1 end for ${windowSize}::integer)) end as event,
        ${executorResult(sql)} as "resultBody"
        from history_events where owner=${owner} and session=${input.session}
        and ordinal>=${from} order by ordinal limit ${input.limit ?? eventsPerWindow}`
      : sql`select ordinal, details::jsonb ||
   case when body is null then '{}'::jsonb else jsonb_build_object('body',body) end as event
   from (select ordinal,body,details,coalesce(sum(octet_length(body)) over (order by ordinal rows between unbounded preceding and 1 preceding),0) as preceding_bytes
   from history_events where owner=${owner} and session=${input.session}
   and ordinal>=${from} order by ordinal limit ${input.limit ?? eventsPerPage}) page
   where preceding_bytes<4194304 order by ordinal`
  ).pipe(Effect.flatMap(decodePage));

  const counterpart = yield* toolCounterparts(
    owner,
    input.session,
    rows.flatMap(({ event }) => ("call" in event ? [event] : [])),
  );

  const resultOf = (event: typeof ToolCall.Type) => {
    const result = counterpart(event);

    return Predicate.isNumber(result) ? result : null;
  };

  const failureOf = yield* callFailures(
    owner,
    input.session,
    rows.flatMap(({ event }) =>
      event.kind === "call" ? [{ call: event.call, result: resultOf(event) }] : [],
    ),
  );

  const compactions = (yield* readCompactions(owner, [input.session])).get(input.session);

  const events = rows.map<(typeof SessionPage.Type.events)[number]>(({ resultBody, ...row }) => {
    const { event } = row;
    const compaction = compactions?.get(row.ordinal);

    if (event.kind === "call") {
      const failure = failureOf({ call: event.call, result: resultOf(event) });

      return { ...row, counterpart: counterpart(event), ...(failure && { failure }) };
    }

    const entry =
      event.kind === "result"
        ? { ...row, counterpart: counterpart(event) }
        : { ...row, ...(compaction && { compaction }) };

    if (entry.event.kind !== "result" || resultBody === null) {
      return entry;
    }

    const calls = executorCalls(resultBody ?? entry.event.body);

    return Array.isArrayNonEmpty(calls) ? { ...entry, executorCalls: calls } : entry;
  });

  const next = from + events.length;
  const firstPage = from === 0 && (window?.offset ?? 0) === 0;

  return {
    session,
    events,
    ...(firstPage && { usage: yield* sessionUsage(owner, input.session) }),
    from: next < session.events ? next : null,
  };
});
