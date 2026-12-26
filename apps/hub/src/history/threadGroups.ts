import { Effect } from "effect";
import { SqlClient } from "effect/sql";

import type { SessionId } from "@fleetfrog/protocol/domain/history";
import type { UserId } from "@fleetfrog/protocol/domain/user";

interface Changed {
  readonly sessions: readonly (typeof SessionId.Type)[];
  readonly threads: readonly string[];
}

export const groupThreads = Effect.fnUntraced(function* (
  owner: UserId,
  { sessions, threads }: Changed,
) {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`with changed as materialized (
      select distinct coalesce(copy_of,session) as conversation from history_sessions
      where owner=${owner} and session=any(${sessions}::uuid[])
    ), affected as materialized (
      select unnest(${threads}::text[]) as thread
      union
      select t.thread from changed
      join history_sessions c on c.owner=${owner}
        and (c.session=changed.conversation or c.copy_of=changed.conversation)
      join history_threads t on t.owner=c.owner and t.session=c.session
    ), candidates as materialized (
      select distinct coalesce(h.copy_of,h.session) as conversation from affected
      join history_threads t on t.owner=${owner} and t.thread=affected.thread and t.current
      join history_sessions h on h.owner=t.owner and h.session=t.session
    ), members as materialized (
      select conversation,thread,proof from (
        select distinct on (conversation) conversation,t.thread,c.session as proof from candidates
        join history_sessions c on c.owner=${owner} and (c.session=conversation or c.copy_of=conversation)
        join history_threads t on t.owner=c.owner and t.session=c.session and t.current
        order by conversation,c.session=conversation desc,c.active_at desc nulls last,c.session
      ) proven join affected using(thread)
    ), grouped as (
      select m.conversation,
        count(*) over (partition by m.thread) as size,
        m.proof,
        first_value(m.conversation) over newest as latest,
        first_value(m.proof) over newest as latest_proof,
        first_value(coalesce(s.started_by,s.possible_starters[1])) over oldest as launcher,
        first_value(s.possible_starters) over oldest as launchers,
        first_value(m.conversation) over oldest as first,
        first_value(m.proof) over oldest as first_proof
      from members m join history_sessions s on s.owner=${owner} and s.session=m.conversation
      where not s.purged and s.parent is null and s.started_at is not null
      window newest as (partition by m.thread order by s.active_at desc nulls last,m.conversation),
        oldest as (partition by m.thread order by s.started_at,m.conversation)
    ), placed as (
      select conversation,
        case when size>1 then case when conversation=latest then 'latest' else 'earlier' end end as role,
        case when size>1 then case when conversation=latest then launcher else latest end end as under,
        case when size>1 then case when conversation=latest
          then array[proof,first,first_proof]||launchers else array[proof,latest_proof] end end as evidence
      from (
        select conversation from members union select conversation from changed
      ) touched left join grouped using(conversation)
    )
    update history_sessions h set thread_role=placed.role,placed_under=placed.under,
      place_evidence=placed.evidence
    from placed
    where h.owner=${owner} and (h.session=placed.conversation or h.copy_of=placed.conversation)
      and (h.thread_role,h.placed_under,h.place_evidence)
        is distinct from (placed.role,placed.under,placed.evidence)`;
});
