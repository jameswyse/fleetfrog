import { Context, Effect, Layer, Predicate, Ref, Schema, Semaphore } from "effect";
import { SqlClient } from "effect/sql";

import { Count } from "@fleetfrog/protocol/domain/count";
import { SessionId } from "@fleetfrog/protocol/domain/history";
import { UserId } from "@fleetfrog/protocol/domain/user";

import { ChangeNotices } from "../dashboard/changeNotices.ts";
import { diagnostic, traceDatabase } from "../hubTracing.ts";
import { repeatInBackground } from "../persistence/repeatInBackground.ts";
import { addedWorkingTime } from "./addedWorkingTime.ts";
import {
  appToolNames,
  handoffOpenings,
  readAppCalls,
  readHandoff,
  scriptedAppCall,
  scriptTool,
  withoutPlaceholder,
} from "./apps/sessionApps.ts";
import { lockHistory } from "./lockHistory.ts";
import { markWritersIn } from "./saveWriters.ts";
import { promptBody } from "./sessionHeader.ts";
import { openingMessage, readTime } from "./sessionSummary.ts";
import { givenTitle, readOpening } from "./sessionTitle.ts";
import { messageKey, updateThreads } from "./threadEvidence.ts";

import type { StorageError } from "../persistence/storageFailure.ts";
import type { ThreadEvidence } from "./threadEvidence.ts";

const sessionsPerPass = 25;
const eventsPerRecheck = 25_000;
const openingPrompts = 3;
const maxCallLength = 262_144;

const text = Schema.NullOr(Schema.String);

const decodeOwners = Schema.decodeUnknownEffect(Schema.Array(Schema.Struct({ owner: UserId })));

const decodeUnread = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      session: SessionId,
      read: Count,
      events: Count,
      subagent: Schema.Boolean,
      reread: Schema.Boolean,
      title: text,
      prompts: Schema.Array(Schema.String),
      respondedAt: text,
      startedAt: Schema.NullOr(Schema.Finite),
    }),
  ),
);

const decodeCalls = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      session: SessionId,
      call: Schema.String,
      ordinal: Count,
      name: Schema.String,
      input: Schema.String,
      result: Schema.String,
      at: text,
      called: Count,
    }),
  ),
);

const decodePrompts = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ session: SessionId, ordinal: Count, body: Schema.String })),
);

const readUnread = Effect.fnUntraced(function* (owner: UserId) {
  const sql = yield* SqlClient.SqlClient;

  return yield* sql`with unread as materialized (
      select owner,session,read_events,events,recheck_messages,parent,title,saved_title,started_at,active_at
      from history_sessions
      where owner=${owner} and (read_events<events or recheck_messages)
      order by active_at desc nulls last,session limit ${sessionsPerPass}
    ), budgeted as (
      select *,sum(case when recheck_messages then events else 0 end)
        over (order by active_at desc nulls last,session) as rechecked
      from unread
    )
    select s.session,s.read_events as read,s.events,s.parent is not null as subagent,
      s.read_events=0 or s.recheck_messages and exists(
        select 1 from history_thread_evidence e
        where e.owner=s.owner and e.session=s.session and e.sent_at is not null
      ) as reread,
      (extract(epoch from s.started_at)*1000)::double precision as "startedAt",
      case when s.read_events>0 then s.title else coalesce(s.saved_title,(
        select e.details::json->>'sourceTitle' from history_events e
        where e.owner=s.owner and e.session=s.session and e.ordinal=0 and e.kind='session'
      )) end as title,
      array(select left(e.body,${maxCallLength + 1}::integer) from history_events e
        where e.owner=s.owner and e.session=s.session and e.prompt and e.ordinal<s.events
        order by e.ordinal limit ${openingPrompts}) as prompts,
      (select e.details::json->>'at' from history_events e
        where e.owner=s.owner and e.session=s.session and e.kind='usage' and e.ordinal<s.events
          and e.details::json->>'at' is not null
        order by e.ordinal limit 1) as "respondedAt"
    from budgeted s
    where s.rechecked<=${eventsPerRecheck} or s.rechecked=s.events and s.recheck_messages
    order by s.active_at desc nulls last,s.session`.pipe(Effect.flatMap(decodeUnread));
});

type Unread = Effect.Success<ReturnType<typeof readUnread>>[number];

const newEvents = (unread: readonly Unread[]) =>
  JSON.stringify(
    unread.flatMap(({ session, read, events, subagent, reread }) =>
      subagent || (!reread && read === events)
        ? []
        : [{ session, read: reread ? 0 : read, events }],
    ),
  );

const readHandoffs = Effect.fnUntraced(function* (owner: UserId, unread: readonly Unread[]) {
  const sql = yield* SqlClient.SqlClient;

  const prompts = yield* sql`select s.session,p.ordinal,p.body
    from jsonb_to_recordset(${newEvents(unread)}::jsonb) as s(session uuid,read integer,events integer)
    cross join lateral (
      select e.ordinal,${promptBody(sql)} as body from history_events e
      where e.owner=${owner} and e.session=s.session and e.prompt
        and e.ordinal>=s.read and e.ordinal<s.events offset 0
    ) p
    where exists(select 1 from unnest(${handoffOpenings}::text[]) opening
      where strpos(p.body,opening)>0)
    order by s.session,p.ordinal`.pipe(Effect.flatMap(decodePrompts));

  return prompts.flatMap(({ session, ordinal, body }) => {
    const handoff = readHandoff(body);

    return handoff === null
      ? []
      : [
          {
            session,
            ordinal,
            thread: handoff.thread,
            call: `handoff:${handoff.covered}`,
            title: null,
          },
        ];
  });
});

const readCalls = Effect.fnUntraced(function* (owner: UserId, unread: readonly Unread[]) {
  const sql = yield* SqlClient.SqlClient;

  return yield* sql`with recent as materialized (
      select s.session,s.read,e.ordinal,e.kind,e.call,
        max(e.ordinal) filter (where e.kind='call') over calls as called
      from jsonb_to_recordset(${newEvents(unread)}::jsonb) as s(session uuid,read integer,events integer)
      cross join lateral (
        select ordinal,kind,details::json->>'call' as call from history_events
        where owner=${owner} and session=s.session and kind in ('call','result')
          and ordinal>=s.read and ordinal<s.events offset 0
      ) e
      window calls as (partition by s.session,e.call order by e.ordinal)
    ), matched as (
      select session,call,ordinal,coalesce(called,(
        select max(e.ordinal) from history_events e
        where e.owner=${owner} and e.session=r.session and e.kind='call'
          and e.details::json->>'call'=r.call and e.ordinal<r.read
      )) as called from recent r where kind='result'
    )
    select m.session,m.call,m.ordinal,c.ordinal as called,c.details::json->>'at' as at,
      c.details::json->>'name' as name,left(c.body,${maxCallLength + 1}::integer) as input,
      (
        select left(body,${maxCallLength}::integer) from history_events
        where owner=${owner} and session=m.session and ordinal=m.ordinal
      ) as result
    from matched m
    cross join lateral (
      select ordinal,details,body from history_events
      where owner=${owner} and session=m.session and ordinal=m.called offset 0
    ) c
    where c.details::json->>'name'=any(${appToolNames}::text[])
      or c.details::json->>'name'=${scriptTool} and c.body ~ ${scriptedAppCall}
    order by m.session,m.ordinal`.pipe(Effect.flatMap(decodeCalls));
});

const decodeUpdated = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ linked: Schema.Boolean })),
);

const describeSome = Effect.fnUntraced(function* (owner: UserId) {
  const sql = yield* SqlClient.SqlClient;
  yield* lockHistory(owner);
  const unread = yield* readUnread(owner);
  const calls = Map.groupBy(yield* readCalls(owner, unread), ({ session }) => session);
  const handoffs = Map.groupBy(yield* readHandoffs(owner, unread), ({ session }) => session);
  const appended = unread.filter(({ read, events }) => read < events);
  const worked = yield* addedWorkingTime(owner, appended);

  const evidence: ThreadEvidence[] = [];

  const described = unread.map(
    ({ session, read, events, subagent, title, prompts, respondedAt }) => {
      const called = (calls.get(session) ?? []).flatMap((recorded) => {
        if (recorded.input.length > maxCallLength) {
          return [];
        }

        const facts = readAppCalls(recorded);

        const sent = readTime(recorded.at);

        if (sent !== null) {
          for (const body of facts.flatMap((fact) => fact.messages ?? [])) {
            const message = messageKey(body);

            if (message !== null) {
              evidence.push({
                session,
                ordinal: recorded.called,
                call: recorded.call,
                message,
                body: body.trim(),
                sent,
              });
            }
          }
        }

        return facts.map((fact) => ({ ...fact, ...recorded }));
      });

      const facts = [...(handoffs.get(session) ?? []), ...called];
      const opening = readOpening(prompts);

      const [first] = prompts;

      if (!subagent && first && first.length <= maxCallLength) {
        const body = (opening.message ?? openingMessage(first)).trim();
        const message = messageKey(body);

        if (message !== null) {
          evidence.push({
            session,
            thread: opening.message === null ? null : opening.sender,
            message,
            body,
            ordinal: 0,
          });
        }
      }

      for (const { thread, call, ordinal } of facts) {
        if (thread !== null) {
          evidence.push({ session, thread, call, ordinal });
        }
      }

      const given = facts.map((fact) => givenTitle(fact.title)).findLast(Predicate.isNotNull);

      return {
        session,
        read,
        events,
        title: given ?? givenTitle(withoutPlaceholder(title)) ?? opening.title,
        sender: subagent ? null : opening.sender,
        responded: readTime(respondedAt),
        worked: worked.get(session) ?? 0,
        retitled: facts.flatMap(({ thread, title: renamed, ordinal: factOrdinal }) =>
          read > 0 && factOrdinal >= read && thread !== null && renamed !== null ? [thread] : [],
        ),
      };
    },
  );

  const sessions = unread.map(({ session }) => session);
  const reread = unread.flatMap((item) => (item.reread ? [item.session] : []));

  yield* markWritersIn(owner, appended);

  const updated =
    yield* sql`update history_sessions h set title=d.title,read_events=d.events,recheck_messages=false,
      responded_at=d.responded,sender=d.sender,
      worked=case when h.read_events=0 then 0 else h.worked end+d.worked
    from jsonb_to_recordset(${JSON.stringify(described)}::jsonb)
      as d(session uuid,title text,read integer,events integer,responded timestamptz,sender text,worked bigint)
    where h.owner=${owner} and h.session=d.session
    returning exists(select 1 from history_events e
      where e.owner=h.owner and e.session=h.session and e.ordinal>=d.read
        and e.record_receipts is not null) as linked`.pipe(Effect.flatMap(decodeUpdated));

  yield* updateThreads(owner, { changed: sessions, reread, evidence });

  yield* sql`update history_threads set asked_at=null
    where owner=${owner} and thread=any(${described.flatMap(({ retitled }) => retitled)}::text[])`;

  return updated.some(({ linked }) => linked)
    ? (["sessions", "saves"] as const)
    : (["sessions"] as const);
});

export const nextOwnerToDescribe = (sql: SqlClient.SqlClient, lastDescribed: string) =>
  sql`select owner from (
      (select owner,1 as turn from history_sessions where read_events<events and owner>${lastDescribed}
        order by owner,session limit 1)
      union all
      (select owner,1 from history_sessions where recheck_messages and owner>${lastDescribed}
        order by owner,session limit 1)
      union all
      (select owner,2 from history_sessions where read_events<events
        order by owner,session limit 1)
      union all
      (select owner,2 from history_sessions where recheck_messages
        order by owner,session limit 1)
    ) waiting order by turn,owner limit 1`.pipe(
    Effect.flatMap(decodeOwners),
    Effect.map(([next]) => next?.owner),
  );

export class SessionDescriber extends Context.Service<
  SessionDescriber,
  { readonly describeUnread: Effect.Effect<void, StorageError> }
>()("fleetfrog/SessionDescriber") {
  static readonly layer = Layer.effect(
    SessionDescriber,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const notices = yield* ChangeNotices;
      const oneAtATime = yield* Semaphore.make(1);
      const lastDescribed = yield* Ref.make("");

      const describeNext = Effect.gen(function* () {
        const next = yield* nextOwnerToDescribe(sql, yield* Ref.get(lastDescribed));

        if (next !== undefined) {
          yield* Ref.set(lastDescribed, next);
          const changes = yield* sql.withTransaction(describeSome(next));
          yield* notices.publish(next, changes);
        }

        return next === undefined;
      });

      const describeUnread = describeNext.pipe(
        Effect.repeat({ until: (finished) => finished }),
        Effect.asVoid,
        Effect.provideService(SqlClient.SqlClient, sql),
        traceDatabase,
        oneAtATime.withPermits(1),
        Effect.withSpan("SessionDescriber.describeUnread", diagnostic("history")),
      );

      yield* repeatInBackground(describeUnread, "Describing sessions");

      return SessionDescriber.of({ describeUnread });
    }),
  );
}
