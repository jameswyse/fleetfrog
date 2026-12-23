import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { SessionId } from "@fleetfrog/protocol/domain/history";

import { containsText } from "./searchText.ts";

import type { Statement } from "effect/sql";

type Sql = SqlClient.SqlClient;
type Fragment = Statement.Fragment;

const maxCountedEvents = 5000;
const maxProbedEvents = 1000;
const maxCollectedEvents = 50_000;
const recentSessions = 500;

const decodeMatches = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ session: SessionId, ordinal: Schema.Int })),
);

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

interface Searched {
  readonly visible: Fragment;
  readonly text: string;
  readonly isEarlierCopy: Fragment;
  readonly shownFromEarlierCopy: Fragment;
}

const matchesUnder = Effect.fnUntraced(function* (
  most: number,
  { visible, text, isEarlierCopy, shownFromEarlierCopy }: Searched,
) {
  const sql = yield* SqlClient.SqlClient;

  const matches = yield* sql`select session,e.ordinal from history_events e
      join retained_history_sessions s using(owner,session)
      where ${visible} and not ${isEarlierCopy} and ${containsText(sql, text)}
    union all
    select s.session,e.ordinal from retained_history_sessions s
      join history_events e on e.owner=s.owner and e.session=s.session and e.ordinal=any(s.unshared)
      where ${visible} and ${isEarlierCopy} and ${containsText(sql, text)} and ${shownFromEarlierCopy}
    limit ${most}`.pipe(Effect.flatMap(decodeMatches));

  return matches.length < most
    ? sql`unnest(${matches.map(({ session }) => session)}::uuid[],
        ${matches.map(({ ordinal }) => ordinal)}::integer[])`
    : null;
});

export function countableMatches(searched: Searched) {
  return matchesUnder(maxCountedEvents, searched);
}

interface Search extends Searched {
  readonly remaining: { readonly sessions: Fragment; readonly events: Fragment };
  readonly matchesPerSession: number;
  readonly limit: number;
}

function walkNewest(
  sql: Sql,
  {
    visible,
    text,
    isEarlierCopy,
    shownFromEarlierCopy,
    remaining,
    matchesPerSession,
    limit,
  }: Search,
  sessions: number | null,
) {
  const firstIn = (searched: Fragment) => sql`(
    select e.ordinal from history_events e where e.owner=s.owner and e.session=s.session
      and ${searched} and ${remaining.events} and (${containsText(sql, text)}) is true
    order by e.ordinal limit ${matchesPerSession}
  )`;

  return sql`(select s.session,e.ordinal from (
      select s.owner,s.session,s.started_at,s.active_at,s.copy_of,s.unshared from retained_history_sessions s
      where ${visible} and ${remaining.sessions} order by ${newestFirst(sql)} limit ${sessions}::bigint
    ) s cross join lateral (
      ${firstIn(sql`not ${isEarlierCopy}`)}
      union all
      ${firstIn(sql`${isEarlierCopy} and e.ordinal=any(s.unshared) and ${shownFromEarlierCopy}`)}
    ) e order by ${newestFirst(sql)},e.ordinal limit ${limit})`;
}

export const readNewestMatches = Effect.fnUntraced(function* <A, E>(
  search: Search,
  read: (matches: Fragment) => Effect.Effect<readonly A[], E, SqlClient.SqlClient>,
) {
  const sql = yield* SqlClient.SqlClient;
  const probed = yield* matchesUnder(maxProbedEvents, search);

  if (probed) {
    return yield* read(probed);
  }

  const newest = yield* read(walkNewest(sql, search, recentSessions));

  if (newest.length === search.limit) {
    return newest;
  }

  const collected = yield* matchesUnder(maxCollectedEvents, search);

  return yield* read(collected ?? walkNewest(sql, search, null));
});
