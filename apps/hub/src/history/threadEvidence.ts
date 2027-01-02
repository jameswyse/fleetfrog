import { createHash } from "node:crypto";

import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { SessionId } from "@fleetfrog/protocol/domain/history";

import { placeThreads } from "./currentThreads.ts";
import { placeScratchSessions } from "./matchSessions.ts";
import { startersInThread } from "./startersInThread.ts";
import { groupThreads } from "./threadGroups.ts";

import type { Statement } from "effect/sql";

import type { UserId } from "@fleetfrog/protocol/domain/user";

type Session = typeof SessionId.Type;

export type ThreadEvidence = { readonly session: Session; readonly ordinal: number } & (
  | { readonly thread: string; readonly call: string; readonly message?: never }
  | { readonly thread: string | null; readonly message: string; readonly body: string }
  | {
      readonly call: string;
      readonly message: string;
      readonly body: string;
      readonly sent: string;
    }
);

export function messageKey(text: string) {
  const message = text.trim();

  return message.length < 64 || message.includes("\0") || !message.isWellFormed()
    ? null
    : createHash("sha256").update(message).digest("hex");
}

const decodePlaced = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ session: SessionId })),
);

const placeSessions = Effect.fnUntraced(function* (
  owner: UserId,
  sessions: readonly (typeof SessionId.Type)[],
  threads: readonly string[],
  matches: readonly { readonly child: Session; readonly starter: Session }[],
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
      select c.session,coalesce(m.starter,starters.known) as known,starters.possible
      from children c left join parents p using(sender)
      left join jsonb_to_recordset(${JSON.stringify(matches)}::jsonb) as m(child uuid,starter uuid) on m.child=c.session
      cross join lateral ${starters} starters
    ) placed
    where h.owner=${owner} and h.session=placed.session
      and (h.started_by,h.possible_starters) is distinct from (placed.known,placed.possible)
    returning h.session`.pipe(Effect.flatMap(decodePlaced));

  return placed.map(({ session }) => session);
});

const decodeThreads = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Union([
      Schema.Struct({ thread: Schema.String }),
      Schema.Struct({ child: SessionId, starter: SessionId }),
    ]),
  ),
);

const decodeRemoved = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ message: Schema.NullOr(Schema.String) })),
);

function relatedMessages(sql: SqlClient.SqlClient, owner: UserId, messages: Statement.Fragment) {
  return sql`select message from history_thread_messages
    where owner=${owner} and ending && (
      select range_agg(ending) from history_thread_messages
      where owner=${owner} and ending && (
        select range_agg(ending) from history_thread_messages where owner=${owner} and message in (${messages})
      )
    )`;
}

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
    returning message`.pipe(Effect.flatMap(decodeRemoved));

  yield* sql`with incoming as materialized (
      select * from jsonb_to_recordset(${JSON.stringify(evidence)}::jsonb)
        as e(session uuid,ordinal integer,thread text,call text,message text,sent timestamptz,body text)
    ), saved as (
      insert into history_thread_messages(owner,message,body,ending)
      select ${owner},message,body,message_ending(prefix,prefix || decode('ff','hex'))
      from (select distinct on (message) message,body from incoming where message is not null) m
      cross join lateral (select substring(convert_to(reverse(right(body,512)),'UTF8') for 512) as prefix) key
      on conflict do nothing
    )
    insert into history_thread_evidence(owner,session,ordinal,thread,call,message,sent_at)
    select ${owner},session,ordinal,thread,call,message,sent from incoming`;

  const messages = [
    ...new Set([...removed, ...evidence].flatMap(({ message }) => (message ? [message] : []))),
  ];

  const affected = yield* sql`with forgotten as (
      delete from history_thread_messages m
      where owner=${owner} and message=any(${messages}::text[]) and not exists(
        select 1 from history_thread_evidence e where e.owner=m.owner and e.message=m.message
      )
    )
    select distinct session from history_thread_evidence
    where owner=${owner} and message in (
      ${relatedMessages(sql, owner, sql`select unnest(${messages}::text[])`)}
    )`.pipe(Effect.flatMap(decodePlaced));

  const sessions = [...new Set([...changed, ...affected.map(({ session }) => session)])];

  yield* sql`set local work_mem to '64MB'`;

  const known = yield* sql`with wanted as materialized (
      select distinct message from history_thread_evidence
      where owner=${owner} and session=any(${sessions}::uuid[]) and message is not null
    ), related as materialized (
      select e.*
      from history_thread_evidence e
      where e.owner=${owner} and e.message=any(array(
        select message from wanted
        union (${relatedMessages(sql, owner, sql`select message from wanted`)})
      ))
    ), pairs as materialized (
      select s.message as sent,r.message as opening,octet_length(s.body)<=octet_length(r.body) as complete
      from history_thread_messages r
      cross join lateral (
        select message,body from history_thread_messages
        where owner=r.owner and ending && r.ending offset 0
      ) s
      where r.owner=${owner} and r.message in (select message from related where call is null)
        and (s.message=r.message or right(r.body,length(s.body))=s.body or right(s.body,length(r.body))=r.body)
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
    ), candidates as (
      select distinct on (r.session,s.machine,s.source_tool,s.started_at,s.call,s.message)
        r.session as child,r.thread,s.session,s.ordinal,s.call,s.message,
        p.complete
      from pairs p join senders s on s.message=p.sent join related r on r.message=p.opening
      join history_sessions h on h.owner=r.owner and h.session=r.session
      where r.call is null and s.sent_at<h.started_at and s.session<>r.session
      order by r.session,s.machine,s.source_tool,s.started_at,s.call,s.message,s.fork_seen_at nulls first,s.session,s.ordinal desc
    ), matches as (
      select * from candidates c where complete
        or not exists(select 1 from candidates whole where whole.child=c.child and whole.complete)
    ), disputed as (
      select message from matches group by message having count(distinct thread)>1
    ), unique_matches as materialized (
      select child,thread,session,call,ordinal from (
        select m.*,min(session::text) over same_child=max(session::text) over same_child
          and not bool_or(message in (select message from disputed)) over same_child as settled
        from matches m window same_child as (partition by child)
      ) checked where settled
    ), proofs as (
      select thread,session,call,ordinal,false as inferred from history_thread_evidence
      where owner=${owner} and session=any(${sessions}::uuid[]) and message is null
      union all
      select thread,session,call,ordinal,true from unique_matches where thread is not null and session=any(${sessions}::uuid[])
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
    select thread,null::uuid as child,null::uuid as starter from replaced
    union select thread,null,null from saved
    union select null,child,session from unique_matches where thread is null`.pipe(
    Effect.flatMap(decodeThreads),
  );

  yield* sql`set local work_mem to default`;

  const threads = known.flatMap((row) => ("thread" in row ? [row.thread] : []));

  const moved = yield* placeThreads(owner, sessions, threads);

  const placed = yield* placeSessions(
    owner,
    sessions,
    [...threads, ...moved.map(({ thread }) => thread)],
    known.filter((row) => "child" in row),
  );

  const scratch = yield* placeScratchSessions(owner, changed.length > 0 ? sessions : undefined);

  yield* groupThreads(owner, {
    sessions: [...sessions, ...moved.map(({ session }) => session), ...placed, ...scratch],
    threads,
  });
});
