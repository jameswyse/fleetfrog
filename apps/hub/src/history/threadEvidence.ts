import { createHash } from "node:crypto";

import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { SessionId } from "@fleetfrog/protocol/domain/history";

import { placeThreads } from "./currentThreads.ts";
import { placeScratchSessions } from "./matchSessions.ts";
import { startersInThread } from "./startersInThread.ts";
import { groupThreads } from "./threadGroups.ts";

import type { UserId } from "@fleetfrog/protocol/domain/user";

type Session = typeof SessionId.Type;

export type ThreadEvidence = { readonly session: Session; readonly ordinal: number } & (
  | { readonly thread: string; readonly call: string; readonly message?: never }
  | { readonly thread: string; readonly message: string }
  | { readonly call: string; readonly message: string; readonly sent: string }
);

export function messageKey(text: string) {
  const message = text.trim();

  return message.length < 64 ? null : createHash("sha256").update(message).digest("hex");
}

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
    candidates: sql`select * from unnest(p.candidates) as candidate(
      session uuid,started_at timestamptz,active_at timestamptz,fork_seen_at timestamptz,
      responded_at timestamptz,current boolean)`,
    at: sql`c.started_at`,
  });

  const placed = yield* sql`with children as materialized (
      select session,sender,started_at from history_sessions
      where owner=${owner} and (session=any(${sessions}::uuid[]) or sender=any(${threads}::text[]))
    ), parents as materialized (
      select wanted.sender,(
        select array_agg(row(s.session,s.started_at,s.active_at,s.fork_seen_at,s.responded_at,t.current))
        from history_threads t join history_sessions s using(owner,session)
        where t.owner=${owner} and t.thread=wanted.sender
      ) as candidates
      from (select distinct sender from children where sender is not null) wanted
    )
    update history_sessions h
    set started_by=placed.known,possible_starters=placed.possible
    from (
      select c.session,starters.* from children c left join parents p using(sender)
      cross join lateral ${starters} starters
    ) placed
    where h.owner=${owner} and h.session=placed.session
      and (h.started_by,h.possible_starters) is distinct from (placed.known,placed.possible)
    returning h.session`.pipe(Effect.flatMap(decodePlaced));

  return placed.map(({ session }) => session);
});

const decodeMessages = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ message: Schema.NullOr(Schema.String) })),
);

const decodeThreads = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ thread: Schema.String })),
);

export const updateThreads = Effect.fnUntraced(function* (
  owner: UserId,
  {
    changed,
    reread,
    evidence,
  }: {
    readonly changed: readonly Session[];
    readonly reread: readonly Session[];
    readonly evidence: readonly ThreadEvidence[];
  },
) {
  const sql = yield* SqlClient.SqlClient;

  const removed = yield* sql`delete from history_thread_evidence
    where owner=${owner} and (session=any(${reread}::uuid[])
      or session=any(${changed}::uuid[]) and call is null)
    returning message`.pipe(Effect.flatMap(decodeMessages));

  yield* sql`insert into history_thread_evidence(owner,session,ordinal,thread,call,message,sent_at)
    select ${owner},session,ordinal,thread,call,message,sent
    from jsonb_to_recordset(${JSON.stringify(evidence)}::jsonb)
      as e(session uuid,ordinal integer,thread text,call text,message text,sent timestamptz)`;

  const messages = [...removed, ...evidence].flatMap(({ message }) => (message ? [message] : []));

  const affected = yield* sql`select distinct session from history_thread_evidence
    where owner=${owner} and message=any(${messages}::text[]) and sent_at is not null`.pipe(
    Effect.flatMap(decodePlaced),
  );

  const sessions = [...changed, ...affected.map(({ session }) => session)];

  const known = yield* sql`with related as materialized (
      select e.* from history_thread_evidence e
      where e.owner=${owner} and e.message in (
        select distinct message from history_thread_evidence
        where owner=${owner} and session=any(${sessions}::uuid[]) and sent_at is not null
      )
    ), senders as materialized (
      select e.*,s.machine,s.source_tool,s.started_at,s.fork_seen_at
      from related e join history_sessions s using(owner,session)
      where e.sent_at is not null and not exists (
        select 1 from related copy
        join history_sessions f using(owner,session)
        cross join lateral (
          select 1 from history_activity a
          where a.owner=copy.owner and a.session=copy.session
            and a.kind='tool' and a.source='log' and a.key=copy.call and a.reader>0
            and a.event=copy.ordinal and a.details->>'outcome'<>'ok'
          limit 1
        ) failed
        where copy.owner=e.owner and copy.message=e.message and copy.call=e.call
          and (f.machine,f.source_tool,f.started_at) is not distinct from (s.machine,s.source_tool,s.started_at)
      )
    ), responses as (
      update history_sessions h set responded_at=sent.first_sent
      from (select session,min(sent_at) as first_sent from senders
        where session=any(${changed}::uuid[]) group by session) sent
      where h.owner=${owner} and h.session=sent.session and (h.responded_at is null or h.responded_at>sent.first_sent)
    ), matches as (
      select distinct on (r.session,s.machine,s.source_tool,s.started_at,s.call)
        r.session as child,r.thread,s.session,s.ordinal,s.call
      from senders s join related r using(owner,message)
      join history_sessions h on h.owner=r.owner and h.session=r.session
      where r.call is null and s.sent_at<h.started_at and s.session<>r.session
        and not exists(select 1 from related other
          where other.owner=r.owner and other.message=r.message and other.thread<>r.thread)
      order by r.session,s.machine,s.source_tool,s.started_at,s.call,s.fork_seen_at nulls first,s.session,s.ordinal desc
    ), unique_matches as (
      select child from matches group by child having count(distinct session)=1
    ), proofs as (
      select thread,session,call,ordinal,false as inferred from history_thread_evidence
      where owner=${owner} and session=any(${sessions}::uuid[]) and message is null
      union all
      select thread,session,call,ordinal,true from matches join unique_matches using(child) where session=any(${sessions}::uuid[])
    ), held as materialized (
      select thread,session,array_agg(distinct call) as calls,max(ordinal) as named_at,bool_and(inferred) as inferred
      from proofs group by thread,session
    ), replaced as (
      delete from history_threads t where t.owner=${owner} and t.session=any(${sessions}::uuid[])
        and not exists(select 1 from held h where h.thread=t.thread and h.session=t.session)
      returning thread
    ), saved as (
      insert into history_threads as t(owner,thread,session,calls,named_at,inferred)
      select ${owner},thread,session,calls,named_at,inferred from held
      on conflict(owner,thread,session) do update set calls=excluded.calls,named_at=excluded.named_at,inferred=excluded.inferred
      returning thread
    )
    select thread from replaced union select thread from saved`.pipe(Effect.flatMap(decodeThreads));

  const threads = known.map(({ thread }) => thread);

  const moved = yield* placeThreads(owner, sessions, threads);

  const placed = yield* placeSessions(owner, sessions, [
    ...threads,
    ...moved.map(({ thread }) => thread),
  ]);

  const scratch = yield* placeScratchSessions(owner, changed.length > 0 ? sessions : undefined);

  yield* groupThreads(owner, {
    sessions: [...sessions, ...moved.map(({ session }) => session), ...placed, ...scratch],
    threads,
  });
});
