import { Context, Effect, Layer, Schema, Semaphore } from "effect";
import { SqlClient } from "effect/sql";

import { Count } from "@fleetfrog/protocol/domain/count";
import { SessionId } from "@fleetfrog/protocol/domain/history";
import { UserId } from "@fleetfrog/protocol/domain/user";

import { diagnostic } from "../../hubTracing.ts";
import { repeatInBackground } from "../../persistence/repeatInBackground.ts";
import { lockHistory } from "../lockHistory.ts";

import type { Statement } from "effect/sql";

import type { StorageError } from "../../persistence/storageFailure.ts";

const decodeOwners = Schema.decodeUnknownEffect(Schema.Array(Schema.Struct({ owner: UserId })));

const Recording = Schema.Struct({
  session: SessionId,
  events: Count,
  compared: Count,
  copyOf: Schema.NullOr(SessionId),
});
type Recording = typeof Recording.Type;

const decodeRecordings = Schema.decodeUnknownEffect(Schema.Array(Recording));

const decodeSameStart = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ ...Recording.fields, later: Schema.Boolean })),
);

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

const isSettled = (sql: SqlClient.SqlClient, session: string) =>
  sql`not ${sql(session)}.purged and ${sql(session)}.parent is null
    and ${sql(session)}.events=${sql(session)}.target`;

const startedTogether = (sql: SqlClient.SqlClient) =>
  sql`o.owner=h.owner and o.started_at=h.started_at and o.session<>h.session
    and o.source_tool is not distinct from h.source_tool and o.machine=h.machine
    and ${isSettled(sql, "o")}`;

const skipUnique = Effect.fnUntraced(function* (owner: UserId) {
  const sql = yield* SqlClient.SqlClient;
  yield* lockHistory(owner);

  yield* sql`update history_sessions h set compared_events=events,unplaced_fork_of=null
    where h.owner=${owner} and h.compared_events<h.events and (
      h.parent is not null
      or h.events=h.target and h.copy_of is null
        and not exists(select 1 from history_sessions o where ${startedTogether(sql)})
        and not exists(select 1 from history_sessions c where c.owner=h.owner and c.copy_of=h.session)
    )`;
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

  const [recording] = yield* sql`select h.session,h.events,h.compared_events as compared,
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

  return yield* sql`select o.session,o.events,o.compared_events as compared,o.copy_of as "copyOf",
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
  sql`select ordinal,kind,body,details::json->>'call' as call from history_events
    where owner=${owner} and session=${session} and ordinal<${events} and ${kinds}`;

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
});

const readUnshared = Effect.fnUntraced(function* (owner: UserId, { copy, of }: Copy) {
  const sql = yield* SqlClient.SqlClient;
  const others = sql`kind in ('user','developer','system','result') and body<>''`;

  const unshared = yield* sql`select own.ordinal from (${eventsOf(sql, owner, copy, others)}) own
    where not exists(
      select 1 from (${eventsOf(sql, owner, of, others)}) held
      where held.kind=own.kind and held.body=own.body
    ) order by own.ordinal`.pipe(Effect.flatMap(decodeOrdinals));

  return unshared.map(({ ordinal }) => ordinal);
});

const isUnchanged = (sql: SqlClient.SqlClient, owner: UserId, recording: Recording, name: string) =>
  sql`${sql(name)}.owner=${owner} and ${sql(name)}.session=${recording.session}
    and not ${sql(name)}.purged and ${sql(name)}.events>=${recording.events}
    and ${sql(name)}.compared_events>=${recording.compared}`;

const joinCopy = Effect.fnUntraced(function* (owner: UserId, pair: Copy) {
  const sql = yield* SqlClient.SqlClient;
  const { copy, of } = pair;
  const unshared = yield* readUnshared(owner, pair);

  yield* Effect.gen(function* () {
    yield* lockHistory(owner);

    const joined = yield* sql`update history_sessions h
      set copy_of=${of.session},unshared=${unshared}::integer[],
        compared_events=${copy.events},unplaced_fork_of=null
      from history_sessions l
      where ${isUnchanged(sql, owner, copy, "h")} and ${isUnchanged(sql, owner, of, "l")}
        and l.copy_of is null
      returning h.session`;

    if (joined.length > 0) {
      yield* sql`update history_sessions set copy_of=${of.session}
        where owner=${owner} and copy_of=${copy.session}`;
    }
  }).pipe(sql.withTransaction);
});

const standAlone = Effect.fnUntraced(function* (owner: UserId, recording: Recording) {
  const sql = yield* SqlClient.SqlClient;

  yield* Effect.gen(function* () {
    yield* lockHistory(owner);

    yield* sql`update history_sessions h
      set copy_of=null,unshared='{}',compared_events=${recording.events},unplaced_fork_of=null
      where ${isUnchanged(sql, owner, recording, "h")}`;
  }).pipe(sql.withTransaction);
});

const releaseCopies = Effect.fnUntraced(function* (owner: UserId, { session }: Recording) {
  const sql = yield* SqlClient.SqlClient;

  yield* Effect.gen(function* () {
    yield* lockHistory(owner);

    yield* sql`update history_sessions set copy_of=null,unshared='{}',compared_events=0
      where owner=${owner} and copy_of=${session}`;
  }).pipe(sql.withTransaction);
});

const placeSession = Effect.fnUntraced(function* (owner: UserId, recording: Recording) {
  if (recording.compared === 0) {
    yield* releaseCopies(owner, recording);
  }

  const sameStart = yield* readSameStart(owner, recording);
  const current = sameStart.find(({ session }) => session === recording.copyOf);
  const others = sameStart.filter(({ copyOf }) => copyOf === null);

  for (const of of current ? [current] : others) {
    const isCopy = yield* holdsWork(owner, { copy: recording, of });

    if (
      isCopy &&
      (of === current || of.later || !(yield* holdsWork(owner, { copy: of, of: recording })))
    ) {
      return yield* joinCopy(owner, { copy: recording, of });
    }
  }

  yield* standAlone(owner, recording);

  for (const copy of others) {
    const pair = { copy, of: { ...recording, compared: recording.events } };

    if (yield* holdsWork(owner, pair)) {
      yield* joinCopy(owner, pair);
    }
  }

  return undefined;
});

export class CopyFinder extends Context.Service<
  CopyFinder,
  { readonly findCopies: Effect.Effect<void, StorageError> }
>()("fleetfrog/CopyFinder") {
  static readonly layer = Layer.effect(
    CopyFinder,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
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
