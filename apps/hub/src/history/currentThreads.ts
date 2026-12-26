import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { SessionId } from "@fleetfrog/protocol/domain/history";

import type { UserId } from "@fleetfrog/protocol/domain/user";

const decodePlaced = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ session: SessionId })),
);

export const placeThreads = Effect.fnUntraced(function* (
  owner: UserId,
  sessions: readonly (typeof SessionId.Type)[],
  threads: readonly string[],
) {
  const sql = yield* SqlClient.SqlClient;

  const placed =
    yield* sql`update history_threads t set current=t.thread is not distinct from placed.thread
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
      where h.owner=${owner} and (h.session=any(${sessions}::uuid[]) or exists(
        select 1 from history_threads n
        where n.owner=h.owner and n.session=h.session and n.thread=any(${threads}::text[])
      ))
    ) placed
    where t.owner=${owner} and t.session=placed.session
      and t.current<>(t.thread is not distinct from placed.thread)
    returning t.session`.pipe(Effect.flatMap(decodePlaced));

  return placed.map(({ session }) => session);
});
