import { Context, Effect, Layer, Predicate, Schema, Semaphore } from "effect";
import { SqlClient } from "effect/sql";

import { Count } from "@fleetfrog/protocol/domain/count";
import { SessionId } from "@fleetfrog/protocol/domain/history";
import { UserId } from "@fleetfrog/protocol/domain/user";

import { ChangeNotices } from "../dashboard/changeNotices.ts";
import { diagnostic } from "../hubTracing.ts";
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
import { placeThreads } from "./currentThreads.ts";
import { lockHistory } from "./lockHistory.ts";
import { markWritersIn } from "./saveWriters.ts";
import { promptBody } from "./sessionHeader.ts";
import { readTime } from "./sessionSummary.ts";
import { givenTitle, readOpening } from "./sessionTitle.ts";
import { startersInThread } from "./startersInThread.ts";
import { groupThreads } from "./threadGroups.ts";

import type { StorageError } from "../persistence/storageFailure.ts";

const sessionsPerPass = 100;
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
    }),
  ),
);

const decodePrompts = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ session: SessionId, ordinal: Count, body: Schema.String })),
);

const decodeThreads = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ thread: Schema.String })),
);

const readUnread = Effect.fnUntraced(function* (owner: UserId) {
  const sql = yield* SqlClient.SqlClient;

  return yield* sql`with unread as materialized (
      select owner,session,read_events,events,parent,title,saved_title,started_at,active_at
      from history_sessions
      where owner=${owner} and read_events<events
      order by active_at desc nulls last,session limit ${sessionsPerPass}
    )
    select s.session,s.read_events as read,s.events,s.parent is not null as subagent,
      (extract(epoch from s.started_at)*1000)::double precision as "startedAt",
      case when s.read_events>0 then s.title else coalesce(s.saved_title,(
        select e.details::json->>'sourceTitle' from history_events e
        where e.owner=s.owner and e.session=s.session and e.ordinal=0 and e.kind='session'
      )) end as title,
      array(select ${promptBody(sql)} from history_events e
        where e.owner=s.owner and e.session=s.session and e.prompt and e.ordinal<s.events
        order by e.ordinal limit ${openingPrompts}) as prompts,
      (select e.details::json->>'at' from history_events e
        where e.owner=s.owner and e.session=s.session and e.kind='usage' and e.ordinal<s.events
          and e.details::json->>'at' is not null
        order by e.ordinal limit 1) as "respondedAt"
    from unread s order by s.active_at desc nulls last,s.session`.pipe(
    Effect.flatMap(decodeUnread),
  );
});

type Unread = Effect.Success<ReturnType<typeof readUnread>>[number];

const newEvents = (unread: readonly Unread[]) =>
  JSON.stringify(
    unread.flatMap(({ session, read, events, subagent }) =>
      subagent ? [] : [{ session, read, events }],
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

  return yield* sql`with results as materialized (
      select s.session,r.call,r.ordinal
      from jsonb_to_recordset(${newEvents(unread)}::jsonb) as s(session uuid,read integer,events integer)
      cross join lateral (
        select ordinal,details::json->>'call' as call from history_events
        where owner=${owner} and session=s.session and kind='result'
          and ordinal>=s.read and ordinal<s.events offset 0
      ) r
    ), calls as materialized (
      select named.session,named.call,c.ordinal
      from (select distinct session,call from results) named
      cross join lateral (
        select ordinal from history_events
        where owner=${owner} and session=named.session and kind='call'
          and details::json->>'call'=named.call offset 0
      ) c
    ), matched as materialized (
      select session,call,ordinal,added,max(ordinal) filter (where not added)
        over (partition by session,call order by ordinal) as called
      from (
        select session,call,ordinal,true as added from results
        union all select session,call,ordinal,false from calls
      ) both_kinds
    )
    select m.session,m.call,m.ordinal,c.details::json->>'name' as name,
      left(c.body,${maxCallLength}::integer) as input,left(r.body,${maxCallLength}::integer) as result
    from matched m
    cross join lateral (
      select details,body from history_events
      where owner=${owner} and session=m.session and ordinal=m.called offset 0
    ) c
    cross join lateral (
      select body from history_events
      where owner=${owner} and session=m.session and ordinal=m.ordinal offset 0
    ) r
    where m.added and m.called is not null and (c.details::json->>'name'=any(${appToolNames}::text[])
      or c.details::json->>'name'=${scriptTool} and c.body ~ ${scriptedAppCall})
    order by m.session,m.ordinal`.pipe(Effect.flatMap(decodeCalls));
});

const decodePlaced = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ session: SessionId })),
);

const placeSessions = Effect.fnUntraced(function* (
  owner: UserId,
  sessions: readonly (typeof SessionId.Type)[],
  threads: readonly string[],
) {
  const sql = yield* SqlClient.SqlClient;

  const starters = startersInThread(sql, {
    owner: sql`c.owner`,
    thread: sql`c.sender`,
    at: sql`c.started_at`,
  });

  const placed = yield* sql`update history_sessions h
    set started_by=placed.known,possible_starters=placed.possible
    from (
      select c.session,starters.* from history_sessions c cross join lateral ${starters} starters
      where c.owner=${owner}
        and (c.session=any(${sessions}::uuid[]) or c.sender=any(${threads}::text[]))
    ) placed
    where h.owner=${owner} and h.session=placed.session
      and (h.started_by,h.possible_starters) is distinct from (placed.known,placed.possible)
    returning h.session`.pipe(Effect.flatMap(decodePlaced));

  return placed.map(({ session }) => session);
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
  const worked = yield* addedWorkingTime(owner, unread);

  const described = unread.map(
    ({ session, read, events, subagent, title, prompts, respondedAt }) => {
      const called = (calls.get(session) ?? []).flatMap((recorded) =>
        readAppCalls(recorded).map((fact) => ({ ...fact, ...recorded })),
      );

      const facts = [...(handoffs.get(session) ?? []), ...called];

      const opening = readOpening(prompts);
      const given = facts.map((fact) => givenTitle(fact.title)).findLast(Predicate.isNotNull);

      return {
        session,
        read,
        events,
        title: given ?? givenTitle(withoutPlaceholder(title)) ?? opening.title,
        sender: subagent ? null : opening.sender,
        responded: readTime(respondedAt),
        worked: worked.get(session) ?? 0,
        threads: [...Map.groupBy(facts, ({ thread }) => thread)].flatMap(([thread, naming]) =>
          thread === null
            ? []
            : [
                {
                  thread,
                  calls: naming.map(({ call }) => call),
                  named: naming.reduce((latest, { ordinal }) => Math.max(latest, ordinal), 0),
                  retitled: read > 0 && naming.some((fact) => fact.title !== null),
                },
              ],
        ),
      };
    },
  );

  const sessions = unread.map(({ session }) => session);
  const reread = unread.flatMap(({ session, read }) => (read === 0 ? [session] : []));

  const held = JSON.stringify(
    described.flatMap(({ session, threads }) => threads.map((thread) => ({ session, ...thread }))),
  );

  const replaced = yield* sql`delete from history_threads t
    where t.owner=${owner} and t.session=any(${reread}::uuid[]) and not exists(
      select 1 from jsonb_to_recordset(${held}::jsonb) as h(thread text,session uuid)
      where h.thread=t.thread and h.session=t.session
    ) returning thread`.pipe(Effect.flatMap(decodeThreads));

  yield* sql`insert into history_threads as t (owner,thread,session,calls,named_at)
    select ${owner},thread,session,calls,named
    from jsonb_to_recordset(${held}::jsonb) as h(thread text,session uuid,calls text[],named integer)
    on conflict (owner,thread,session) do update set named_at=excluded.named_at,
      calls=case when excluded.session=any(${reread}::uuid[]) then excluded.calls
        else t.calls||excluded.calls end`;

  yield* sql`update history_threads set asked_at=null
    where owner=${owner} and thread=any(${described.flatMap(({ threads }) =>
      threads.flatMap(({ thread, retitled }) => (retitled ? [thread] : [])),
    )}::text[])`;

  yield* markWritersIn(owner, unread);

  const updated = yield* sql`update history_sessions h set title=d.title,read_events=d.events,
      responded_at=d.responded,sender=d.sender,
      worked=case when h.read_events=0 then 0 else h.worked end+d.worked
    from jsonb_to_recordset(${JSON.stringify(described)}::jsonb)
      as d(session uuid,title text,read integer,events integer,responded timestamptz,sender text,worked bigint)
    where h.owner=${owner} and h.session=d.session
    returning exists(select 1 from history_events e
      where e.owner=h.owner and e.session=h.session and e.ordinal>=d.read
        and e.record_receipts is not null) as linked`.pipe(Effect.flatMap(decodeUpdated));

  const current = yield* sql`select distinct thread from history_threads
    where owner=${owner} and session=any(${sessions}::uuid[])`.pipe(Effect.flatMap(decodeThreads));

  const threads = [...replaced, ...current].map(({ thread }) => thread);

  const moved = yield* placeThreads(owner, sessions, threads);

  const placed = yield* placeSessions(owner, sessions, [
    ...threads,
    ...moved.map(({ thread }) => thread),
  ]);

  yield* groupThreads(owner, {
    sessions: [...sessions, ...moved.map(({ session }) => session), ...placed],
    threads,
  });

  return updated.some(({ linked }) => linked)
    ? (["sessions", "saves"] as const)
    : (["sessions"] as const);
});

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

      const describeNext = Effect.gen(function* () {
        const [next] = yield* sql`select owner from history_sessions
          where read_events<events limit 1`.pipe(Effect.flatMap(decodeOwners));

        if (next) {
          const changes = yield* sql.withTransaction(describeSome(next.owner));
          yield* notices.publish(next.owner, changes);
        }

        return next === undefined;
      });

      const describeUnread = describeNext.pipe(
        Effect.repeat({ until: (finished) => finished }),
        Effect.asVoid,
        Effect.provideService(SqlClient.SqlClient, sql),
        Effect.withTracerEnabled(false),
        oneAtATime.withPermits(1),
        Effect.withSpan("SessionDescriber.describeUnread", diagnostic("history")),
      );

      yield* repeatInBackground(describeUnread, "Describing sessions");

      return SessionDescriber.of({ describeUnread });
    }),
  );
}
