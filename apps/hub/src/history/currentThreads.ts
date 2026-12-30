import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { SessionId } from "@fleetfrog/protocol/domain/history";

import type { UserId } from "@fleetfrog/protocol/domain/user";

const decodePlaced = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ session: SessionId, thread: Schema.String })),
);

export const placeThreads = Effect.fnUntraced(function* (
  owner: UserId,
  sessions: readonly (typeof SessionId.Type)[],
  threads: readonly string[],
) {
  const sql = yield* SqlClient.SqlClient;

  return yield* sql`update history_threads t set current=t.thread is not distinct from placed.thread
    from (
      select h.session,own.thread
      from history_sessions h
      left join lateral (
        select e.thread from history_threads e
        where e.owner=h.owner and e.session=h.session and (
          h.fork_seen_at is null or exists(
            select 1 from unnest(e.calls) made(call) where not exists(
              select 1 from history_threads other join history_sessions source using(owner,session)
              where other.owner=e.owner and other.thread=e.thread and other.session<>e.session
                and made.call=any(other.calls)
                and (source.fork_seen_at is null
                  or (source.fork_seen_at,source.session)<(h.fork_seen_at,h.session))
            )
          )
        )
        order by e.named_at desc limit 1
      ) own on true
      where h.owner=${owner} and h.session=any(array(
        select unnest(${sessions}::uuid[])
        union all
        select session from history_threads where owner=${owner} and thread=any(${threads}::text[])
      ))
    ) placed
    where t.owner=${owner} and t.session=placed.session
      and t.current<>(t.thread is not distinct from placed.thread)
    returning t.session,t.thread`.pipe(Effect.flatMap(decodePlaced));
});
