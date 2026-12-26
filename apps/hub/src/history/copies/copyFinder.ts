import { Context, Effect, Layer, Schema, Semaphore } from "effect";
import { SqlClient } from "effect/sql";

import { Count } from "@fleetfrog/protocol/domain/count";
import { SessionId } from "@fleetfrog/protocol/domain/history";
import { UserId } from "@fleetfrog/protocol/domain/user";

import { ChangeNotices } from "../../dashboard/changeNotices.ts";
import { diagnostic } from "../../hubTracing.ts";
import { repeatInBackground } from "../../persistence/repeatInBackground.ts";
import { lockHistory } from "../lockHistory.ts";
import { groupThreads } from "../threadGroups.ts";
import { comparedKind } from "./conversationCopies.ts";

import type { Statement } from "effect/sql";

import type { StorageError } from "../../persistence/storageFailure.ts";

const decodeOwners = Schema.decodeUnknownEffect(Schema.Array(Schema.Struct({ owner: UserId })));

const Recording = Schema.Struct({
  session: SessionId,
  events: Count,
  compared: Count,
  replaced: Count,
  copyOf: Schema.NullOr(SessionId),
});
type Recording = typeof Recording.Type;

const decodeRecordings = Schema.decodeUnknownEffect(Schema.Array(Recording));

const SameStart = Schema.Struct({ ...Recording.fields, later: Schema.Boolean });
type SameStart = typeof SameStart.Type;

const decodeSameStart = Schema.decodeUnknownEffect(Schema.Array(SameStart));

const decodeWaiting = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ session: SessionId })),
);

const decodeOrdinals = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ ordinal: Schema.Int })),
);

interface Copy {
  readonly copy: Recording;
  readonly of: Recording;
}

interface Joining extends Recording {
  readonly unshared: ReadonlyArray<number>;
}

const isSettled = (sql: SqlClient.SqlClient, session: string) =>
  sql`not ${sql(session)}.purged and ${sql(session)}.parent is null
    and ${sql(session)}.events=${sql(session)}.target`;

const startedTogether = (sql: SqlClient.SqlClient) =>
  sql`o.owner=h.owner and o.started_at=h.started_at and o.session<>h.session
    and o.source_tool is not distinct from h.source_tool and o.machine=h.machine
    and ${isSettled(sql, "o")}`;

const settleForks = Effect.fnUntraced(function* (owner: UserId) {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`update history_sessions h set unplaced_fork_of=null
    where h.owner=${owner} and h.unplaced_fork_of is not null and h.compared_events=h.events
      and exists(select 1 from history_sessions source
        where source.owner=h.owner and source.session=h.unplaced_fork_of
          and source.compared_events=source.events and source.events=source.target)`;
});

const skipUnique = Effect.fnUntraced(function* (owner: UserId) {
  const sql = yield* SqlClient.SqlClient;
  yield* lockHistory(owner);

  yield* sql`update history_sessions h set compared_events=events
    where h.owner=${owner} and h.compared_events<h.events and (
      h.parent is not null
      or h.events=h.target and h.copy_of is null
        and not exists(select 1 from history_sessions o where ${startedTogether(sql)})
        and not exists(select 1 from history_sessions c where c.owner=h.owner and c.copy_of=h.session)
    )`;
  yield* settleForks(owner);
});

const readWaiting = Effect.fnUntraced(function* (owner: UserId) {
  const sql = yield* SqlClient.SqlClient;

  return yield* sql`select h.session from history_sessions h
    where h.owner=${owner} and h.compared_events<h.events and ${isSettled(sql, "h")}
      and not exists(select 1 from history_sessions l
        where l.owner=h.owner and l.session=h.copy_of and l.events<l.target)
    order by h.active_at desc nulls last,h.session`.pipe(Effect.flatMap(decodeWaiting));
});

const readRecording = Effect.fnUntraced(function* (owner: UserId, session: typeof SessionId.Type) {
  const sql = yield* SqlClient.SqlClient;

  const [recording] = yield* sql`select h.session,h.events,h.compared_events as compared,h.replaced,
      h.copy_of as "copyOf"
    from history_sessions h
    where h.owner=${owner} and h.session=${session} and h.compared_events<h.events
      and ${isSettled(sql, "h")}`.pipe(Effect.flatMap(decodeRecordings));

  return recording;
});

const readSameStart = Effect.fnUntraced(function* (owner: UserId, { session }: Recording) {
  const sql = yield* SqlClient.SqlClient;

  const opening = (recording: string) =>
    sql`(select row(e.details::json->>'at',e.kind,e.details::json->>'call',md5(e.body))::text
      from history_events e
      where e.owner=${sql(recording)}.owner and e.session=${sql(recording)}.session
        and e.kind in ('assistant','call') and e.ordinal<${sql(recording)}.events
        and e.details::json->>'at' is not null
      order by e.ordinal limit 1)`;

  return yield* sql`select o.session,o.events,o.compared_events as compared,o.replaced,
      o.copy_of as "copyOf",
      (o.active_at,o.events,o.session)>(h.active_at,h.events,h.session) as later
    from history_sessions h join history_sessions o on ${startedTogether(sql)}
    where h.owner=${owner} and h.session=${session} and ${opening("o")}=${opening("h")}
    order by o.active_at desc,o.events desc,o.session desc`.pipe(Effect.flatMap(decodeSameStart));
});

const eventsOf = (
  sql: SqlClient.SqlClient,
  owner: UserId,
  { session, events }: Recording,
  kinds: Statement.Fragment,
) =>
  sql`select ordinal,${comparedKind(sql, "e")} as kind,body,details::json->>'call' as call
    from history_events e
    where owner=${owner} and session=${session} and ordinal<${events} and ${kinds}`;

const withoutNestedLoops = Effect.fnUntraced(function* <A, E, R>(compare: Effect.Effect<A, E, R>) {
  const sql = yield* SqlClient.SqlClient;

  return yield* sql.withTransaction(Effect.andThen(sql`set local enable_nestloop to off`, compare));
});

const holdsWork = Effect.fnUntraced(function* (owner: UserId, { copy, of }: Copy) {
  const sql = yield* SqlClient.SqlClient;
  const calls = sql`kind='call'`;
  const replies = sql`kind='assistant'`;

  const ownReply = yield* sql`select 1 from (
      select body,count(*) as times from (${eventsOf(sql, owner, copy, replies)}) r group by body
    ) own left join (
      select body,count(*) as times from (${eventsOf(sql, owner, of, replies)}) r group by body
    ) held using(body)
    where own.times>coalesce(held.times,0) limit 1`;

  if (ownReply.length > 0) {
    return false;
  }

  const ownCall = yield* sql`select 1 from (${eventsOf(sql, owner, copy, calls)}) own
    where not exists(
      select 1 from (${eventsOf(sql, owner, of, calls)}) held where held.call=own.call
    ) limit 1`;

  return ownCall.length === 0;
}, withoutNestedLoops);

const readUnshared = Effect.fnUntraced(function* (owner: UserId, { copy, of }: Copy) {
  const sql = yield* SqlClient.SqlClient;
  const others = sql`kind in ('user','developer','system','compaction','result') and body<>''`;

  const unshared = yield* sql`select own.ordinal from (${eventsOf(sql, owner, copy, others)}) own
    where not exists(
      select 1 from (${eventsOf(sql, owner, of, others)}) held
      where held.kind=own.kind and held.body=own.body
    ) order by own.ordinal`.pipe(Effect.flatMap(decodeOrdinals));

  return unshared.map(({ ordinal }) => ordinal);
}, withoutNestedLoops);

const findFront = Effect.fnUntraced(function* (
  owner: UserId,
  recording: Recording,
  sameStart: ReadonlyArray<SameStart>,
) {
  for (const of of sameStart.filter(({ copyOf }) => copyOf === null)) {
    if (
      (yield* holdsWork(owner, { copy: recording, of })) &&
      (of.later || !(yield* holdsWork(owner, { copy: of, of: recording })))
    ) {
      return of;
    }
  }

  return undefined;
});

const readJoining = Effect.fnUntraced(function* (
  owner: UserId,
  of: Recording,
  candidates: ReadonlyArray<Recording>,
  sameStart: ReadonlyArray<Recording>,
) {
  const joining: Joining[] = [];
  const unchecked = [...candidates];

  for (const copy of unchecked) {
    if (yield* holdsWork(owner, { copy, of })) {
      joining.push({ ...copy, unshared: yield* readUnshared(owner, { copy, of }) });
      unchecked.push(...sameStart.filter(({ copyOf }) => copyOf === copy.session));
    }
  }

  return joining;
});

const hasChanged = Effect.fnUntraced(function* (owner: UserId, compared: ReadonlyArray<Recording>) {
  const sql = yield* SqlClient.SqlClient;

  const changed = yield* sql`select 1 from jsonb_to_recordset(${JSON.stringify(compared)}::jsonb)
      as c(session uuid,events integer,compared integer,replaced integer)
    where not exists(select 1 from history_sessions h
      where h.owner=${owner} and h.session=c.session and not h.purged
        and h.events>=c.events and h.compared_events>=c.compared and h.replaced=c.replaced) limit 1`;

  return changed.length > 0;
});

const releaseCopies = Effect.fnUntraced(function* (
  owner: UserId,
  fronts: ReadonlyArray<Recording>,
  joining: ReadonlyArray<Joining>,
) {
  const sql = yield* SqlClient.SqlClient;
  const sessions = (recordings: ReadonlyArray<Recording>) => recordings.map((r) => r.session);

  yield* sql`update history_sessions set copy_of=null,unshared='{}',compared_events=0
    where owner=${owner} and copy_of=any(${sessions(fronts)}::uuid[])
      and session<>all(${sessions(joining)}::uuid[])`;
});

const joinCopies = Effect.fnUntraced(function* (
  owner: UserId,
  front: Recording,
  joining: ReadonlyArray<Joining>,
) {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`update history_sessions h set copy_of=${front.session},unshared=j.unshared,
      compared_events=j.events
    from jsonb_to_recordset(${JSON.stringify(joining)}::jsonb)
      as j(session uuid,events integer,unshared integer[])
    where h.owner=${owner} and h.session=j.session`;
});

const putInFront = Effect.fnUntraced(function* (
  owner: UserId,
  { session, events, compared }: Recording,
) {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`update history_sessions c set unshared=array(
      select e.ordinal from history_events e
      where e.owner=c.owner and e.session=c.session and e.ordinal=any(c.unshared) and not exists(
        select 1 from history_events f where f.owner=c.owner and f.session=${session}
          and f.ordinal>=${compared} and f.ordinal<${events} and ${comparedKind(sql, "f")}=${comparedKind(sql, "e")} and f.body=e.body
      ) order by e.ordinal
    ) where c.owner=${owner} and c.copy_of=${session} and c.unshared<>'{}'`;

  yield* sql`update history_sessions
    set copy_of=null,unshared='{}',compared_events=${events}
    where owner=${owner} and session=${session}`;
}, withoutNestedLoops);

const placeSession = Effect.fnUntraced(function* (owner: UserId, recording: Recording) {
  const sql = yield* SqlClient.SqlClient;
  const isResent = recording.compared === 0;
  const sameStart = yield* readSameStart(owner, recording);
  const front = yield* findFront(owner, recording, sameStart);

  const candidates = front
    ? [recording]
    : sameStart.filter(
        ({ copyOf }) => copyOf === null || (isResent && copyOf === recording.session),
      );

  const joining = yield* readJoining(owner, front ?? recording, candidates, sameStart);

  yield* Effect.gen(function* () {
    yield* lockHistory(owner);

    if (yield* hasChanged(owner, [recording, ...(front ? [front] : []), ...joining])) {
      return;
    }

    yield* releaseCopies(owner, isResent ? [recording, ...joining] : joining, joining);

    if (!front) {
      yield* putInFront(owner, recording);
    }

    yield* joinCopies(owner, front ?? recording, joining);
    yield* groupThreads(owner, {
      sessions: [recording.session, ...(recording.copyOf ? [recording.copyOf] : [])],
      threads: [],
    });
    yield* settleForks(owner);
  }).pipe(sql.withTransaction);
});

export class CopyFinder extends Context.Service<
  CopyFinder,
  { readonly findCopies: Effect.Effect<void, StorageError> }
>()("fleetfrog/CopyFinder") {
  static readonly layer = Layer.effect(
    CopyFinder,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const notices = yield* ChangeNotices;
      const oneAtATime = yield* Semaphore.make(1);

      const findCopies = Effect.gen(function* () {
        const owners = yield* sql`select distinct owner from history_sessions
          where compared_events<events`.pipe(Effect.flatMap(decodeOwners));

        for (const { owner } of owners) {
          yield* sql.withTransaction(skipUnique(owner));

          for (const { session } of yield* readWaiting(owner)) {
            const recording = yield* readRecording(owner, session);

            if (recording) {
              yield* placeSession(owner, recording);
              yield* notices.publish(owner, ["sessions"]);
            }
          }
        }
      }).pipe(
        Effect.provideService(SqlClient.SqlClient, sql),
        Effect.withTracerEnabled(false),
        oneAtATime.withPermits(1),
        Effect.withSpan("CopyFinder.findCopies", diagnostic("history")),
      );

      yield* repeatInBackground(findCopies, "Finding copies of sessions");

      return CopyFinder.of({ findCopies });
    }),
  );
}
