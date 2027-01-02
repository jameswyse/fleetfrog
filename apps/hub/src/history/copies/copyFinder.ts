import { Context, Effect, Layer, Schema, Semaphore } from "effect";
import { SqlClient } from "effect/sql";

import { Count } from "@fleetfrog/protocol/domain/count";
import { SessionId } from "@fleetfrog/protocol/domain/history";
import { UserId } from "@fleetfrog/protocol/domain/user";

import { ChangeNotices } from "../../dashboard/changeNotices.ts";
import { diagnostic, traceDatabase } from "../../hubTracing.ts";
import { repeatInBackground } from "../../persistence/repeatInBackground.ts";
import { lockHistory } from "../lockHistory.ts";
import { isFinished } from "../sessionProgress.ts";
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
  codexFork: Schema.Boolean,
  project: Schema.NullOr(Schema.String),
  copyOf: Schema.NullOr(SessionId),
});
type Recording = typeof Recording.Type;

const decodeRecordings = Schema.decodeUnknownEffect(Schema.Array(Recording));

const Candidate = Schema.Struct({ ...Recording.fields, later: Schema.Boolean });
type Candidate = typeof Candidate.Type;

const decodeCandidate = Schema.decodeUnknownEffect(Schema.Array(Candidate));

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
    and ${isFinished(sql, session)}`;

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
          and source.compared_events=source.events and ${isFinished(sql, "source")})`;
});

const shortQueue = 100;

const readShortQueue = Effect.fnUntraced(function* (owner: UserId) {
  const sql = yield* SqlClient.SqlClient;

  const queue = yield* sql`select session from history_sessions
    where owner=${owner} and compared_events<events
    order by session limit ${shortQueue + 1}`.pipe(Effect.flatMap(decodeWaiting));

  return queue.length > shortQueue ? undefined : queue.map(({ session }) => session);
});

const isQueued = (
  sql: SqlClient.SqlClient,
  queue: ReadonlyArray<typeof SessionId.Type> | undefined,
) =>
  queue === undefined
    ? sql`h.compared_events<h.events`
    : sql`h.session=any(${queue}::uuid[]) and h.compared_events<h.events`;

export const skipWithoutCopies = Effect.fnUntraced(function* (owner: UserId) {
  const sql = yield* SqlClient.SqlClient;
  const queue = yield* readShortQueue(owner);

  yield* sql`update history_sessions h set compared_events=events
    where h.owner=${owner} and ${isQueued(sql, queue)} and (
      h.parent is not null
      or ${isFinished(sql, "h")} and h.copy_of is null
        and not exists(select 1 from history_sessions o where ${startedTogether(sql)})
        and (h.source_tool is not null or (h.fork_of is null and not exists(
          select 1 from history_sessions f where f.owner=h.owner and f.fork_of=h.session)))
        and not exists(select 1 from history_sessions c where c.owner=h.owner and c.copy_of=h.session)
    )`;
});

const skipUnique = Effect.fnUntraced(function* (owner: UserId) {
  const sql = yield* SqlClient.SqlClient;
  yield* lockHistory(owner);

  yield* sql`update history_sessions f set compared_events=0
    from history_sessions h
    where h.owner=${owner} and h.source_tool is null and h.compared_events=0
      and h.compared_events<h.events and ${isSettled(sql, "h")}
      and f.owner=h.owner and f.machine=h.machine and f.source_tool is null
      and f.fork_of=h.session and f.copy_of is null and f.compared_events>0`;

  yield* skipWithoutCopies(owner);
  yield* settleForks(owner);
});

export const readWaiting = Effect.fnUntraced(function* (owner: UserId) {
  const sql = yield* SqlClient.SqlClient;
  const queue = yield* readShortQueue(owner);

  return yield* sql`select h.session from history_sessions h
    where h.owner=${owner} and ${isQueued(sql, queue)} and ${isSettled(sql, "h")}
      and not exists(select 1 from history_sessions l
        where l.owner=h.owner and l.session=h.copy_of and not ${isFinished(sql, "l")})
    order by h.active_at desc nulls last,h.session`.pipe(Effect.flatMap(decodeWaiting));
});

const readRecording = Effect.fnUntraced(function* (owner: UserId, session: typeof SessionId.Type) {
  const sql = yield* SqlClient.SqlClient;

  const [recording] = yield* sql`select h.session,h.events,h.compared_events as compared,h.replaced,
      coalesce(h.assigned_project,h.project) as project,
      (h.source_tool is null and h.fork_of is not null) as "codexFork",h.copy_of as "copyOf"
    from history_sessions h
    where h.owner=${owner} and h.session=${session} and h.compared_events<h.events
      and ${isSettled(sql, "h")}`.pipe(Effect.flatMap(decodeRecordings));

  return recording;
});

const readCandidates = Effect.fnUntraced(function* (owner: UserId, { session }: Recording) {
  const sql = yield* SqlClient.SqlClient;

  const opening = (recording: string) =>
    sql`(select row(e.details::json->>'at',e.kind,e.details::json->>'call',md5(e.body))::text
      from history_events e
      where e.owner=${sql(recording)}.owner and e.session=${sql(recording)}.session
        and e.kind in ('assistant','call') and e.ordinal<${sql(recording)}.events
        and e.details::json->>'at' is not null
      order by e.ordinal limit 1)`;

  return yield* sql`with recursive relatives(session,fork_of,machine) as (
      select session,fork_of,machine from history_sessions
      where owner=${owner} and session=${session} and source_tool is null
      union
      select o.session,o.fork_of,o.machine from relatives r join history_sessions o
        on (o.fork_of=r.session or o.session=r.fork_of) and o.machine=r.machine
        and o.owner=${owner} and o.source_tool is null and ${isSettled(sql, "o")}
    )
    select o.session,o.events,o.compared_events as compared,o.replaced,
      coalesce(o.assigned_project,o.project) as project,
      (o.source_tool is null and o.fork_of is not null) as "codexFork",o.copy_of as "copyOf",
      (coalesce(o.active_at,'-infinity'),o.events,o.session)>
        (coalesce(h.active_at,'-infinity'),h.events,h.session) as later
    from history_sessions h join history_sessions o on (${startedTogether(sql)}
        and ${opening("o")}=${opening("h")}
        and (h.source_tool is not null or (h.fork_of is null and o.fork_of is null)))
      or (o.owner=h.owner and o.session<>h.session and o.session in (select session from relatives)
        and ${opening("h")} is not null)
    where h.owner=${owner} and h.session=${session}
    order by o.active_at desc nulls last,o.events desc,o.session desc`.pipe(
    Effect.flatMap(decodeCandidate),
  );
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

export const withoutNestedLoops = Effect.fnUntraced(function* <A, E, R>(
  compare: Effect.Effect<A, E, R>,
) {
  const sql = yield* SqlClient.SqlClient;

  return yield* sql`set local enable_nestloop to off`.pipe(
    Effect.andThen(compare),
    Effect.tap(() => sql`set local enable_nestloop to default`),
    sql.withTransaction,
  );
});

const codexMessages = (sql: SqlClient.SqlClient, owner: UserId, { session, events }: Recording) =>
  sql`select row_number() over(order by ordinal) as position,kind,body,
      details::jsonb - 'at' - 'turn' as details
    from history_events where owner=${owner} and session=${session} and ordinal<${events}
      and kind in ('user','developer','system','assistant','call','result','compaction')`;

const holdsWork = Effect.fnUntraced(function* (owner: UserId, { copy, of }: Copy) {
  const sql = yield* SqlClient.SqlClient;

  if (copy.codexFork || of.codexFork) {
    if (copy.project !== of.project) {
      return false;
    }

    const differences = yield* sql`select 1 from (${codexMessages(sql, owner, copy)}) a
      full join (${codexMessages(sql, owner, of)}) b using(position)
      where (a.kind,a.body,a.details) is distinct from (b.kind,b.body,b.details) limit 1`;

    return differences.length === 0;
  }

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
  related: ReadonlyArray<Candidate>,
) {
  for (const of of related.filter(({ copyOf }) => copyOf === null)) {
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
  related: ReadonlyArray<Recording>,
) {
  const joining: Joining[] = [];
  const unchecked = [...candidates];

  for (const copy of unchecked) {
    if (yield* holdsWork(owner, { copy, of })) {
      joining.push({
        ...copy,
        unshared: copy.codexFork || of.codexFork ? [] : yield* readUnshared(owner, { copy, of }),
      });
      unchecked.push(...related.filter(({ copyOf }) => copyOf === copy.session));
    }
  }

  return joining;
});

const hasChanged = Effect.fnUntraced(function* (owner: UserId, compared: ReadonlyArray<Recording>) {
  const sql = yield* SqlClient.SqlClient;

  const changed = yield* sql`select 1 from jsonb_to_recordset(${JSON.stringify(compared)}::jsonb)
      as c(session uuid,events integer,compared integer,replaced integer,project text)
    where not exists(select 1 from history_sessions h
      where h.owner=${owner} and h.session=c.session and not h.purged
        and (h.source_tool is not null or ((h.target=c.events or h.ended_short) and coalesce(h.assigned_project,h.project) is not distinct from c.project))
        and h.events>=c.events and h.compared_events>=c.compared and h.replaced=c.replaced for update) limit 1`;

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
  const related = yield* readCandidates(owner, recording);
  const front = yield* findFront(owner, recording, related);

  const candidates = front
    ? [recording]
    : related.filter(({ copyOf }) => copyOf === null || (isResent && copyOf === recording.session));

  if (front && (recording.codexFork || front.codexFork)) {
    candidates.push(
      ...related.filter(({ session, copyOf }) => session !== front.session && copyOf === null),
    );
  }

  const joining = yield* readJoining(owner, front ?? recording, candidates, related);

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
        traceDatabase,
        oneAtATime.withPermits(1),
        Effect.withSpan("CopyFinder.findCopies", diagnostic("history")),
      );

      yield* repeatInBackground(findCopies, "Finding copies of sessions");

      return CopyFinder.of({ findCopies });
    }),
  );
}
