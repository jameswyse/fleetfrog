import { Effect, Schema, Struct } from "effect";
import { SqlClient } from "effect/sql";

import {
  SessionCost,
  SessionId,
  SessionTimeline,
  StartedTotals,
} from "@fleetfrog/protocol/domain/history";

import { conversations, familyTotals } from "../../usage/sessionTotals.ts";
import { conversationSessions, isEarlierCopy } from "../copies/conversationCopies.ts";
import { openSession } from "../openSession.ts";
import { isoTime } from "../sessionHeader.ts";
import { readableBy, visibleTitle } from "../visibleHistory.ts";
import { costOf } from "./runTotals.ts";
import { workingPeriods } from "./workingPeriods.ts";

import type { Statement } from "effect/sql";

import type { HistoryRead } from "@fleetfrog/protocol/domain/history";

import type { HistoryReader } from "../visibleHistory.ts";

const decodeStarted = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      ...Struct.omit(StartedTotals.value.fields, ["cost", "startedBy", "working"]),
      known: Schema.NullOr(SessionCost.fields.known),
      complete: SessionCost.fields.complete,
      tokens: SessionTimeline.fields.total.fields.tokens,
      starter: SessionId,
    }),
  ),
);

const decodeTree = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ session: SessionId, recording: SessionId })),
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
      join retained_history_sessions started on started.owner=r.owner and started.session=r.session
      join retained_history_sessions starter
        on starter.owner=r.owner and starter.session=started.starter
      join retained_history_sessions holder on holder.owner=p.owner and holder.session=p.session
        and coalesce(holder.copy_of,holder.session)=coalesce(starter.copy_of,starter.session)
      where p.owner=${reader.owner} and p.session=any(${starters}) group by r.session
    ) copied on copied.session=s.session
    where s.owner=${reader.owner} and ${readableBy(sql, reader, "s")}
      and s.starter=any(${starters}))`;
}

export const readStartedSessions = Effect.fnUntraced(function* (
  reader: HistoryReader,
  starters: Statement.Fragment,
) {
  const sql = yield* SqlClient.SqlClient;

  return yield* sql`select s.session,${visibleTitle(sql, reader, "s")} as title,s.tool,s.machine,
      case when s.parent is null then 'app' else 'subagent' end as kind,s.starter,
      ${isoTime(sql, sql`beneath.started_at`)} as "startedAt",${isoTime(sql, sql`s.active_at`)} as "activeAt",
      t.known,t.complete,t.tokens
    from (${familyTotals(sql, reader, conversations(sql, reader, wasStartedBy(sql, reader, starters)))}) t
    join retained_history_sessions s on s.owner=${reader.owner} and s.session=t.session
    join ${startedBeneath(sql, reader, starters)} beneath on beneath.session=s.session
    order by beneath.started_at nulls last,s.session`.pipe(Effect.flatMap(decodeStarted));
});

const readTree = Effect.fnUntraced(function* (
  reader: HistoryReader,
  session: typeof SessionId.Type,
) {
  const sql = yield* SqlClient.SqlClient;

  return yield* sql`with recursive tree as (
      select x.session from retained_history_sessions x
      where x.owner=${reader.owner} and x.session=${session}
      union
      select s.session from tree t
        join retained_history_sessions p on p.owner=${reader.owner} and p.session=t.session
        join retained_history_sessions s on s.owner=p.owner
          and s.starter=any(${conversationSessions(sql, reader, "p")})
      where ${readableBy(sql, reader, "s")} and not ${isEarlierCopy(sql, reader, "s")}
    )
    select session,unnest(${conversationSessions(sql, reader, "p")}) as recording
    from tree join retained_history_sessions p using(session) where p.owner=${reader.owner}`.pipe(
    Effect.flatMap(decodeTree),
  );
});

export const readStartedTotals = Effect.fnUntraced(function* (
  reader: HistoryReader,
  { session }: HistoryRead["StartedTotals"],
) {
  const sql = yield* SqlClient.SqlClient;
  yield* openSession(reader, session);
  const tree = yield* readTree(reader, session);
  const holding = new Map(tree.map((member) => [member.recording, member.session]));

  const started = (yield* readStartedSessions(reader, sql`${[...holding.keys()]}::uuid[]`)).filter(
    (run) => holding.get(run.session) !== holding.get(session),
  );

  const working = yield* workingPeriods(reader.owner, started);

  return started.map(({ known, complete, tokens: _, starter, ...run }): StartedTotals[number] => {
    const startedBy = holding.get(starter) ?? null;

    return {
      ...run,
      startedBy: startedBy === session ? null : startedBy,
      working: working.get(run.session) ?? null,
      cost: costOf({ known, complete }),
    };
  });
});
