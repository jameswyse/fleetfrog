import { Array, Effect, Schema, Struct } from "effect";
import { SqlClient } from "effect/sql";

import {
  SearchResults,
  SessionList,
  SessionMatches,
  SessionPage,
  eventsPerWindow,
  windowSize,
} from "@fleetfrog/protocol/domain/history";

import { executorCalls, executorResult } from "./executorCalls.ts";
import { newestFirst, readNewestMatches, startedAfter } from "./newestMatches.ts";
import { openSession } from "./openSession.ts";
import { containsText, matchedText, runSearch } from "./searchText.ts";
import { isoTime, startedBy } from "./sessionHeader.ts";
import { sessionUsage } from "./sessionUsage.ts";
import { toolCounterparts } from "./toolCounterparts.ts";
import { visibleHistory } from "./visibleHistory.ts";

import type { Statement } from "effect/sql";

import type { HistoryRead } from "@fleetfrog/protocol/domain/history";

import type { HistoryReader } from "./visibleHistory.ts";

const hitsPerPage = 50;

const decodeHits = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      ...SearchResults.fields.hits.value.fields,
      startedAt: SessionList.fields.sessions.value.fields.startedAt,
    }),
  ),
);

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
  { text, project, session, before }: HistoryRead["Search"],
) {
  const sql = yield* SqlClient.SqlClient;
  const { offset, snippet } = matchedText(sql, text);

  const visible = sql`${yield* visibleHistory(reader, project === undefined ? project : [project])}
    ${session ? sql`and s.session=${session}` : sql``}`;

  const [, resumed, passed] = before?.split("/") ?? [];
  const sessions = before ? startedAfter(sql, before, sql`true`) : sql`true`;

  const unread = (ordinal: Statement.Fragment) =>
    before ? sql`(s.session<>${resumed}::uuid or ${ordinal}>${passed}::bigint)` : sql`true`;

  const readHits = (matches: Statement.Fragment) =>
    sql`with page as (
      select * from (
        select s.*,m.ordinal
        from retained_history_sessions s join ${matches} m(session,ordinal) using(session)
        where ${visible} and ${sessions} and ${unread(sql`m.ordinal`)} offset 0
      ) s order by ${newestFirst(sql)},s.ordinal limit ${hitsPerPage + 1}
    )
    select e.id::text,s.project,s.tool,s.session,s.ordinal,e.kind,${offset} as "offset",
      ${snippet} as snippet,s.events<s.target as incomplete,s.title,${startedBy(sql, reader)},
      ${isoTime(sql, sql`s.started_at`)} as "startedAt"
    from page s join history_events e using(owner,session,ordinal)
    order by ${newestFirst(sql)},s.ordinal`.pipe(Effect.flatMap(decodeHits));

  const found = yield* (
    session
      ? readHits(sql`(select e.session,e.ordinal from history_events e
          where e.owner=${reader.owner} and e.session=${session} and ${containsText(sql, text)})`)
      : readNewestMatches(
          {
            visible,
            text,
            remaining: { sessions, events: unread(sql`e.ordinal`) },
            matchesPerSession: hitsPerPage + 1,
            limit: hitsPerPage + 1,
          },
          readHits,
        )
  ).pipe(runSearch);

  const hits = found.slice(0, hitsPerPage);
  const last = hits.at(-1);

  return {
    hits: hits.map(Struct.omit(["startedAt"])),
    before:
      last && found.length > hitsPerPage
        ? `${last.startedAt ?? ""}/${last.session}/${last.ordinal}`
        : null,
  };
});

export const findMatches = Effect.fnUntraced(function* (
  reader: HistoryReader,
  { session, text }: HistoryRead["SessionMatches"],
) {
  const sql = yield* SqlClient.SqlClient;

  return yield* sql`select e.ordinal,e."offset" from (
      select s.owner,s.session from retained_history_sessions s
      where ${yield* visibleHistory(reader)} and s.session=${session} offset 0
    ) s cross join lateral (
      select e.ordinal,${matchedText(sql, text).offset} as "offset" from history_events e
      where e.owner=s.owner and e.session=s.session and ${containsText(sql, text)} offset 0
    ) e order by e.ordinal`.pipe(Effect.flatMap(decodeMatches), runSearch);
});

export const readSession = Effect.fnUntraced(function* (
  reader: HistoryReader,
  input: HistoryRead["Session"],
) {
  const { owner } = reader;
  const sql = yield* SqlClient.SqlClient;
  const session = yield* openSession(reader, input.session);

  const from =
    input.window === "latest" ? Math.max(0, session.events - eventsPerWindow) : (input.from ?? 0);

  const window = input.window === "latest" ? { ordinal: from, offset: 0 } : input.window;

  const rows = yield* (
    window
      ? sql`select ordinal,coalesce(length(body),0) as length,details::jsonb ||
        case when body is null then '{}'::jsonb else jsonb_build_object('body',
          substring(body from case when ordinal=${window.ordinal}
            then ${window.offset + 1}::integer else 1 end for ${windowSize}::integer)) end as event,
        ${executorResult(sql)} as "resultBody"
        from history_events where owner=${owner} and session=${input.session}
        and ordinal>=${from} order by ordinal limit ${eventsPerWindow}`
      : sql`select ordinal, details::jsonb ||
   case when body is null then '{}'::jsonb else jsonb_build_object('body',body) end as event
   from (select ordinal,body,details,coalesce(sum(octet_length(body)) over (order by ordinal rows between unbounded preceding and 1 preceding),0) as preceding_bytes
   from history_events where owner=${owner} and session=${input.session}
   and ordinal>=${from} order by ordinal limit 50) page
   where preceding_bytes<4194304 order by ordinal`
  ).pipe(Effect.flatMap(decodePage));

  const counterpart = yield* toolCounterparts(
    owner,
    input.session,
    rows.flatMap(({ event }) => ("call" in event ? [event] : [])),
  );

  const events = rows.map<(typeof SessionPage.Type.events)[number]>(({ resultBody, ...row }) => {
    const { event } = row;
    const entry = "call" in event ? { ...row, counterpart: counterpart(event) } : row;

    if (entry.event.kind !== "result" || resultBody === null) {
      return entry;
    }

    const calls = executorCalls(resultBody ?? entry.event.body);

    return Array.isArrayNonEmpty(calls) ? { ...entry, executorCalls: calls } : entry;
  });

  const next = from + events.length;
  const { reported, usage } = yield* sessionUsage(owner, input.session);

  return {
    session,
    events,
    reported,
    usage,
    from: next < session.events ? next : null,
  };
});
