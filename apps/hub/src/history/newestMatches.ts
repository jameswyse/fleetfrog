import { Array, Duration, Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { SessionId } from "@fleetfrog/protocol/domain/history";

import {
  containsText,
  hasText,
  firstTerm,
  hasTrigram,
  inSessions,
  limitReads,
  preferringWorkers,
  withLimitedReads,
} from "./searchText.ts";
import { isoTime } from "./sessionHeader.ts";

import type { Statement } from "effect/sql";

import type { ListOrder, SessionOrder } from "@fleetfrog/protocol/domain/history";
import type { UserId } from "@fleetfrog/protocol/domain/user";

import type { SearchTerms } from "./searchText.ts";

type Sql = SqlClient.SqlClient;
type Fragment = Statement.Fragment;

const maxCountedEvents = 5000;

const firstGroup = { sessions: 100, events: 50_000 };
const largestGroup = 800;
const sessionsPerLookup = 100;
const millisPerGroup = 400;
const millisPerLimit = 500;
const longestWithMatches = 1500;
const longestWithoutMatches = 5000;

const Match = Schema.Struct({
  session: SessionId,
  ordinal: Schema.NullOr(Schema.Int),
  numbering: Schema.Int,
});
type Match = typeof Match.Type;

const decodeMatches = Schema.decodeUnknownEffect(Schema.Array(Match));

const Searchable = Schema.Struct({
  session: SessionId,
  at: Schema.NullOr(Schema.String),
  events: Schema.Int,
});

type Searchable = typeof Searchable.Type;

const decodeSearchable = Schema.decodeUnknownEffect(Schema.Array(Searchable));

const orderedBy = {
  active: "active_at",
  started: "started_at",
  edited: "edited_at",
} satisfies Record<ListOrder, string>;

export function newestFirst(sql: Sql, order: ListOrder) {
  return sql`s.${sql(orderedBy[order])} desc nulls last,s.session`;
}

export function listedAfter(
  sql: Sql,
  { before, order }: { readonly before: string; readonly order: ListOrder },
  sameSession: Fragment,
) {
  const [last, session] = before.split("/");
  const at = sql`s.${sql(orderedBy[order])}`;
  const next = sql`(s.session>${session}::uuid or s.session=${session}::uuid and ${sameSession})`;

  return last
    ? sql`(${at}<${last}::timestamptz or ${at} is null or ${at}=${last}::timestamptz and ${next})`
    : sql`(${at} is null and ${next})`;
}

export function matchRows(sql: Sql, owner: UserId, matches: readonly Match[]) {
  return sql`(select session,ordinal
    from unnest(${matches.map(({ session }) => session)}::uuid[],
      ${matches.map(({ ordinal }) => ordinal)}::integer[],
      ${matches.map(({ numbering }) => numbering)}::integer[]) found(session,ordinal,numbering)
    join retained_history_sessions s using(session,numbering) where s.owner=${owner})`;
}

interface Searched {
  readonly owner: UserId;
  readonly visible: Fragment;
  readonly text: SearchTerms;
  readonly titles: boolean;
  readonly isEarlierCopy: Fragment;
  readonly shownFromEarlierCopy: Fragment;
}

interface Search extends Searched {
  readonly order: SessionOrder;
  readonly remaining: { readonly sessions: Fragment; readonly events: Fragment };
  readonly matchesPerSession: number;
  readonly limit: number;
}

const matchesWithin = Effect.fnUntraced(function* (
  {
    owner,
    visible,
    text,
    titles,
    isEarlierCopy,
    shownFromEarlierCopy,
    order,
    remaining,
    matchesPerSession,
    limit,
  }: Search,
  sessions: readonly Searchable[] | "all",
) {
  const sql = yield* SqlClient.SqlClient;

  const events = sql`select e.owner,e.session,e.ordinal,e.kind,e.prompt,e.details,e.body
    from history_events e`;

  const lookups =
    sessions === "all"
      ? [sql`${events} where ${containsText(sql, text)}`]
      : Array.chunksOf(sessions, sessionsPerLookup).map((chunk) => {
          const ids = chunk.map(({ session }) => session);

          return sql`${events} where ${inSessions(sql, ids, text)} and ${containsText(sql, text)}`;
        });

  const listed =
    sessions === "all" ? sql`${visible} and ${remaining.sessions}` : sql`s.owner=${owner}`;

  const among =
    sessions === "all"
      ? sql``
      : sql`and s.session=any(${sessions.map(({ session }) => session)}::uuid[])`;

  const place = sql(orderedBy[order]);

  const inText = sql`select session,numbering,${place},ordinal from (
      select s.session,s.numbering,s.${place},e.ordinal,row_number() over (partition by s.session order by e.ordinal) as place
      from (${sql.join(" union all ", false)(lookups)}) e
        join retained_history_sessions s using(owner,session)
      where ${listed} and ${remaining.events}
        and (not ${isEarlierCopy} or e.ordinal=any(s.unshared) and ${shownFromEarlierCopy})
    ) s where place<=${matchesPerSession}`;

  const inTextOrTitle = sql`with found as (${inText})
    select * from found union all (
      select s.session,s.numbering,s.${place},null::integer as ordinal
      from retained_history_sessions s
      where ${listed} ${among}
        and ${hasText(sql, sql`s.title`, text)} and not ${isEarlierCopy}
        and not exists(select 1 from found where found.session=s.session)
    )`;

  return yield* sql`select session,ordinal,numbering from (${titles ? inTextOrTitle : inText}) s
    order by ${newestFirst(sql, order)},ordinal limit ${limit}`.pipe(Effect.flatMap(decodeMatches));
});

interface Found {
  readonly matches: readonly Match[];
  readonly stoppedAfter: Searchable | null;
}

function nextGroup(sessions: readonly Searchable[], most: typeof firstGroup) {
  let events = 0;
  let size = 0;

  for (const session of sessions.slice(0, most.sessions)) {
    events += session.events;

    if (size > 0 && events > most.events) {
      break;
    }

    size += 1;
  }

  return sessions.slice(0, size);
}

export const findNewestMatches = Effect.fnUntraced(function* (search: Search) {
  const sql = yield* SqlClient.SqlClient;
  const { visible, order, remaining, limit } = search;

  const sessions =
    yield* sql`select s.session,${isoTime(sql, sql`s.${sql(orderedBy[order])}`)} as at,s.events
    from retained_history_sessions s where ${visible} and ${remaining.sessions}
    order by ${newestFirst(sql, order)}`.pipe(Effect.flatMap(decodeSearchable));

  const matches: Match[] = [];
  let searched = 0;
  let most = firstGroup;
  let elapsed = 0;
  let limited = Infinity;

  const stopped = (): Found => ({ matches, stoppedAfter: sessions[searched - 1] ?? null });

  const searchGroups = Effect.gen(function* () {
    while (searched < sessions.length && matches.length < limit) {
      const longest = matches.length > 0 ? longestWithMatches : longestWithoutMatches;

      if (longest - elapsed < millisPerGroup) {
        return stopped();
      }

      const left = longestWithoutMatches - elapsed;
      const longestRead = Math.ceil(left / millisPerLimit) * millisPerLimit;

      if (searched > 0 && longestRead < limited) {
        yield* limitReads(longestRead);
        limited = longestRead;
      }

      const isFirst = searched === 0;
      const group = nextGroup(sessions.slice(searched), most);
      const [duration, found] = yield* matchesWithin(search, group).pipe(Effect.timed);

      const millis = Math.max(Duration.toMillis(duration), 1);
      matches.push(...found);
      searched += group.length;
      elapsed += millis;

      const events = group.reduce((total, session) => total + session.events, 0);
      most = {
        sessions: largestGroup,
        events: Math.ceil((events * millisPerGroup) / millis),
      };

      if (
        isFirst &&
        matches.length === 0 &&
        sessions.length - searched > largestGroup &&
        elapsed < longestWithoutMatches - millisPerGroup &&
        hasTrigram.test(firstTerm(search.text))
      ) {
        const [attempt, all] = yield* withLimitedReads(
          Effect.andThen(limitReads(millisPerGroup), matchesWithin(search, "all")),
        ).pipe(
          Effect.catchReason("SqlError", "StatementTimeoutError", () => Effect.succeed(null)),
          Effect.timed,
        );

        if (all !== null) {
          return { matches: all, stoppedAfter: null };
        }

        elapsed += Duration.toMillis(attempt);
      }
    }

    return { matches, stoppedAfter: null } satisfies Found;
  });

  return yield* withLimitedReads(preferringWorkers(searchGroups)).pipe(
    Effect.catchReason("SqlError", "StatementTimeoutError", (_, error) =>
      searched > 0 ? Effect.succeed(stopped()) : Effect.fail(error),
    ),
  );
});

export const countableMatches = Effect.fnUntraced(function* (searched: Searched) {
  const sql = yield* SqlClient.SqlClient;

  const { matches, stoppedAfter } = yield* findNewestMatches({
    ...searched,
    order: "started",
    remaining: { sessions: sql`true`, events: sql`true` },
    matchesPerSession: maxCountedEvents,
    limit: maxCountedEvents,
  });

  return stoppedAfter || matches.length >= maxCountedEvents
    ? null
    : matchRows(sql, searched.owner, matches);
});
