import { Array, Duration, Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { SessionId } from "@fleetfrog/protocol/domain/history";

import { containsText, inSessions } from "./searchText.ts";
import { isoTime } from "./sessionHeader.ts";

import type { Statement } from "effect/sql";

type Sql = SqlClient.SqlClient;
type Fragment = Statement.Fragment;

const maxCountedEvents = 5000;

const firstGroup = 100;
const largestGroup = 800;
const sessionsPerLookup = 100;
const millisPerGroup = 400;
const longestWithMatches = 1500;
const longestWithoutMatches = 5000;

const Match = Schema.Struct({ session: SessionId, ordinal: Schema.Int });
type Match = typeof Match.Type;

const decodeMatches = Schema.decodeUnknownEffect(Schema.Array(Match));

const Searchable = Schema.Struct({
  session: SessionId,
  startedAt: Schema.NullOr(Schema.String),
});

type Searchable = typeof Searchable.Type;

const decodeSearchable = Schema.decodeUnknownEffect(Schema.Array(Searchable));

export function newestFirst(sql: Sql) {
  return sql`s.started_at desc nulls last,s.session`;
}

export function startedAfter(sql: Sql, before: string, sameSession: Fragment) {
  const [startedAt, session] = before.split("/");
  const next = sql`(s.session>${session}::uuid or s.session=${session}::uuid and ${sameSession})`;

  return startedAt
    ? sql`(s.started_at<${startedAt}::timestamptz or s.started_at is null
        or s.started_at=${startedAt}::timestamptz and ${next})`
    : sql`(s.started_at is null and ${next})`;
}

export function matchRows(sql: Sql, matches: readonly Match[]) {
  return sql`unnest(${matches.map(({ session }) => session)}::uuid[],
    ${matches.map(({ ordinal }) => ordinal)}::integer[])`;
}

interface Searched {
  readonly visible: Fragment;
  readonly text: string;
  readonly isEarlierCopy: Fragment;
  readonly shownFromEarlierCopy: Fragment;
}

interface Search extends Searched {
  readonly remaining: { readonly sessions: Fragment; readonly events: Fragment };
  readonly matchesPerSession: number;
  readonly limit: number;
}

const matchesWithin = Effect.fnUntraced(function* (
  {
    visible,
    text,
    isEarlierCopy,
    shownFromEarlierCopy,
    remaining,
    matchesPerSession,
    limit,
  }: Search,
  sessions: readonly Searchable[],
) {
  const sql = yield* SqlClient.SqlClient;

  const lookups = Array.chunksOf(sessions, sessionsPerLookup).map(
    (chunk) => sql`select e.owner,e.session,e.ordinal,e.kind,e.prompt,e.body from history_events e
      where ${inSessions(
        sql,
        chunk.map(({ session }) => session),
        text,
      )} and ${containsText(sql, text)}`,
  );

  return yield* sql`select session,ordinal from (
      select s.session,s.started_at,e.ordinal,row_number() over (partition by s.session order by e.ordinal) as place
      from (${sql.join(" union all ", false)(lookups)}) e
        join retained_history_sessions s using(owner,session)
      where ${visible} and ${remaining.events}
        and (not ${isEarlierCopy} or e.ordinal=any(s.unshared) and ${shownFromEarlierCopy})
    ) s where place<=${matchesPerSession}
    order by ${newestFirst(sql)},ordinal limit ${limit}`.pipe(Effect.flatMap(decodeMatches));
});

interface Found {
  readonly matches: readonly Match[];
  readonly stoppedAfter: Searchable | null;
}

export const findNewestMatches = Effect.fnUntraced(function* (search: Search) {
  const sql = yield* SqlClient.SqlClient;
  const { visible, remaining, limit } = search;

  const sessions = yield* sql`select s.session,${isoTime(sql, sql`s.started_at`)} as "startedAt"
    from retained_history_sessions s where ${visible} and ${remaining.sessions}
    order by ${newestFirst(sql)}`.pipe(Effect.flatMap(decodeSearchable));

  const matches: Match[] = [];
  let searched = 0;
  let size = firstGroup;
  let elapsed = 0;

  while (searched < sessions.length && matches.length < limit) {
    const longest = matches.length > 0 ? longestWithMatches : longestWithoutMatches;

    if (elapsed + millisPerGroup > longest) {
      return { matches, stoppedAfter: sessions[searched - 1] ?? null } satisfies Found;
    }

    const [duration, found] = yield* matchesWithin(
      search,
      sessions.slice(searched, searched + size),
    ).pipe(Effect.timed);

    const millis = Math.max(Duration.toMillis(duration), 1);
    matches.push(...found);
    searched += size;
    elapsed += millis;
    size = Math.min(Math.ceil((size * millisPerGroup) / millis), largestGroup);
  }

  return { matches, stoppedAfter: null } satisfies Found;
});

export const countableMatches = Effect.fnUntraced(function* (searched: Searched) {
  const sql = yield* SqlClient.SqlClient;

  const { matches, stoppedAfter } = yield* findNewestMatches({
    ...searched,
    remaining: { sessions: sql`true`, events: sql`true` },
    matchesPerSession: maxCountedEvents,
    limit: maxCountedEvents,
  });

  return stoppedAfter || matches.length >= maxCountedEvents ? null : matchRows(sql, matches);
});
