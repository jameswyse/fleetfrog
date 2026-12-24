import { Effect, Schema, Struct } from "effect";
import { SqlClient } from "effect/sql";

import { SessionCost, SessionTimeline, StartedTotals } from "@fleetfrog/protocol/domain/history";

import { conversations, familyTotals } from "../../usage/sessionTotals.ts";
import { conversationSessions, isEarlierCopy } from "../copies/conversationCopies.ts";
import { openSession } from "../openSession.ts";
import { isoTime, startedSessions } from "../sessionHeader.ts";
import { readableBy } from "../visibleHistory.ts";
import { costOf } from "./runTotals.ts";

import type { Statement } from "effect/sql";

import type { HistoryRead } from "@fleetfrog/protocol/domain/history";

import type { HistoryReader } from "../visibleHistory.ts";

const decodeStarted = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      ...Struct.omit(StartedTotals.value.fields, ["cost"]),
      known: Schema.NullOr(SessionCost.fields.known),
      complete: SessionCost.fields.complete,
      tokens: SessionTimeline.fields.total.fields.tokens,
    }),
  ),
);

const wasStartedBy = (
  sql: SqlClient.SqlClient,
  reader: HistoryReader,
  starters: Statement.Fragment,
) => sql`s.starter=any(${starters}) and not ${isEarlierCopy(sql, reader, "s")}`;

export function startedBeneath(
  sql: SqlClient.SqlClient,
  reader: HistoryReader,
  starters: Statement.Fragment,
) {
  return sql`(select s.session,greatest(s.started_at,copied.until) as started_at
    from retained_history_sessions s left join (
      select r.session,max(r.at) as until
      from history_responses p join history_responses r using(owner,key)
      where p.owner=${reader.owner} and p.session=any(${starters}) group by r.session
    ) copied on copied.session=s.session
    where s.owner=${reader.owner} and ${readableBy(sql, reader, "s")}
      and ${wasStartedBy(sql, reader, starters)})`;
}

export const readStartedSessions = Effect.fnUntraced(function* (
  reader: HistoryReader,
  starters: Statement.Fragment,
) {
  const sql = yield* SqlClient.SqlClient;

  return yield* sql`select s.session,s.title,s.tool,s.machine,
      case when s.parent is null then 'app' else 'subagent' end as kind,
      ${isoTime(sql, sql`beneath.started_at`)} as "startedAt",${isoTime(sql, sql`s.active_at`)} as "activeAt",
      started_sessions.*,t.known,t.complete,t.tokens
    from (${familyTotals(sql, reader, conversations(sql, reader, wasStartedBy(sql, reader, starters)))}) t
    join retained_history_sessions s on s.owner=${reader.owner} and s.session=t.session
    join ${startedBeneath(sql, reader, starters)} beneath on beneath.session=s.session
    cross join ${startedSessions(sql, reader, readableBy(sql, reader, "c"))}
    order by beneath.started_at nulls last,s.session`.pipe(Effect.flatMap(decodeStarted));
});

export const readStartedTotals = Effect.fnUntraced(function* (
  reader: HistoryReader,
  { session }: HistoryRead["StartedTotals"],
) {
  const sql = yield* SqlClient.SqlClient;
  yield* openSession(reader, session);

  const started = yield* readStartedSessions(
    reader,
    sql`(select ${conversationSessions(sql, reader, "x")}
      from retained_history_sessions x where x.owner=${reader.owner} and x.session=${session})::uuid[]`,
  );

  return started.map(({ known, complete, tokens: _, ...run }): StartedTotals[number] => ({
    ...run,
    cost: costOf({ known, complete }),
  }));
});
