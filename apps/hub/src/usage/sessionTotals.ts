import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import {
  SessionCost,
  SessionId,
  SessionOutline,
  SessionTimeline,
} from "@fleetfrog/protocol/domain/history";

import {
  conversationRecordings,
  conversationSessions,
} from "../history/copies/conversationCopies.ts";
import { readableBy, type HistoryReader } from "../history/visibleHistory.ts";
import { pricedUsage } from "./pricedUsage.ts";

import type { Statement } from "effect/sql";

import type { UserId } from "@fleetfrog/protocol/domain/user";

const decodeTotals = Schema.decodeUnknownEffect(
  Schema.Tuple([
    Schema.Struct({
      known: Schema.NullOr(SessionCost.fields.known),
      complete: SessionCost.fields.complete,
      counted: SessionOutline.fields.counted,
      events: SessionOutline.fields.eventsWithSubagents,
      activityVersion: SessionOutline.fields.activityVersion,
      tokens: SessionTimeline.fields.total.fields.tokens,
    }),
  ]),
);

const decodeCosts = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      session: SessionId,
      known: Schema.NullOr(SessionCost.fields.known),
      complete: SessionCost.fields.complete,
    }),
  ),
);

const decodeTokens = Schema.decodeUnknownEffect(
  Schema.Tuple([
    Schema.Struct({
      known: Schema.NullOr(SessionOutline.fields.tokens.members[0].fields.known),
      complete: Schema.Boolean,
    }),
  ]),
);

export const conversationTokens = Effect.fnUntraced(function* (
  owner: UserId,
  recordings: ReadonlyArray<typeof SessionId.Type>,
) {
  const sql = yield* SqlClient.SqlClient;

  const [{ known, complete }] = yield* sql`select sum(u.tokens)::double precision as known,
      bool_and(s.counted and not s.usage_unresolved) as complete
    from retained_history_sessions s left join (
      select session,sum(input+cache_read+cache_write+output) as tokens from history_usage
      where owner=${owner} and session=any(${recordings}::uuid[]) group by session
    ) u using(session)
    where s.owner=${owner} and s.session=any(${recordings}::uuid[])`.pipe(
    Effect.flatMap(decodeTokens),
  );

  return known === null ? null : { known, complete };
});

export function conversations(
  sql: SqlClient.SqlClient,
  reader: HistoryReader,
  chosen: Statement.Fragment,
) {
  return sql`select s.session as root,unnest(${conversationSessions(sql, reader, "s")}) as session
    from retained_history_sessions s where ${readableBy(sql, reader, "s")} and ${chosen}`;
}

export function familyTotals(
  sql: SqlClient.SqlClient,
  reader: HistoryReader,
  recordings: Statement.Fragment,
) {
  return sql`with recursive family as (
      select r.root,s.session,s.counted,s.usage_unresolved,s.events
      from (${recordings}) r join retained_history_sessions s using(session)
      where ${readableBy(sql, reader, "s")}
      union
      select f.root,s.session,s.counted,s.usage_unresolved,s.events from retained_history_sessions s
      join family f on s.parent=f.session where ${readableBy(sql, reader, "s")}
    ), spent as (
      select u.session,sum(u.cost) as cost,sum(u.unpriced) as unpriced,sum(u.input) as input,
        sum(u.cache_read) as cache_read,sum(u.cache_write) as cache_write,sum(u.output) as output,
        sum(u.reasoning) as reasoning from (${pricedUsage(sql)}) u
      where u.owner=${reader.owner} and u.session in (select session from family) group by u.session
    )
    select f.root as session,sum(u.cost)::double precision as known,
      bool_and(f.counted and not f.usage_unresolved) and coalesce(sum(u.unpriced),0)=0 as complete,
      case when count(u.session)>0 then json_build_object('input',sum(u.input),
        'cacheRead',sum(u.cache_read),'cacheWrite',sum(u.cache_write),'output',sum(u.output),
        'reasoning',sum(u.reasoning)) end as tokens,
      bool_and(f.counted) as counted,sum(f.events)::integer as events,
      md5(string_agg(concat_ws(' ',h.activity_events,h.activity_chain,h.calls_prepared_from),',' order by f.session))
        as "activityVersion"
    from family f join history_sessions h on h.owner=${reader.owner} and h.session=f.session
    left join spent u on u.session=f.session group by f.root`;
}

export const sessionTotals = Effect.fnUntraced(function* (
  reader: HistoryReader,
  recordings: ReadonlyArray<typeof SessionId.Type>,
) {
  const sql = yield* SqlClient.SqlClient;

  const [{ known, complete, ...totals }] = yield* familyTotals(
    sql,
    reader,
    sql`select null as root,unnest(${recordings}::uuid[]) as session`,
  ).pipe(Effect.flatMap(decodeTotals));

  return { ...totals, complete, cost: known === null ? null : { known, complete } };
});

export const wholeCosts = Effect.fnUntraced(function* (
  reader: HistoryReader,
  sessions: ReadonlyArray<typeof SessionId.Type>,
) {
  const sql = yield* SqlClient.SqlClient;

  const costs = yield* familyTotals(
    sql,
    reader,
    conversationRecordings(sql, reader, sql`s.session=any(${sessions}::uuid[])`),
  ).pipe(Effect.flatMap(decodeCosts));

  return new Map(
    costs.flatMap(({ session, known, complete }) =>
      known === null ? [] : [[session, { known, complete }]],
    ),
  );
});
