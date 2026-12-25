import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { SessionId } from "@fleetfrog/protocol/domain/history";

import type { UserId } from "@fleetfrog/protocol/domain/user";

type Session = typeof SessionId.Type;

const decodeSessions = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ session: SessionId })),
);

export const findMainSession = Effect.fnUntraced(function* (owner: UserId, session: Session) {
  const sql = yield* SqlClient.SqlClient;

  const [main] = yield* sql`with recursive ancestors as (
      select session,parent from history_sessions where owner=${owner} and session=${session}
      union
      select h.session,h.parent from history_sessions h join ancestors a on h.session=a.parent
      where h.owner=${owner} and not h.purged
    )
    select session from ancestors a
    where not exists(select 1 from ancestors b where b.session=a.parent)`.pipe(
    Effect.flatMap(decodeSessions),
  );

  return main?.session ?? session;
});

export const shareProjectWithSubagents = Effect.fnUntraced(function* (
  owner: UserId,
  mainSessions: readonly Session[],
) {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`with recursive family as (
      select session as main,session from history_sessions
      where owner=${owner} and session=any(${mainSessions}::uuid[])
      union
      select f.main,h.session from history_sessions h join family f on h.parent=f.session
      where h.owner=${owner}
    )
    update history_sessions h set project=m.project,assigned_project=m.assigned_project,
      previous_projects=array(
        select distinct id from unnest(
          h.previous_projects || m.previous_projects || array[h.project,h.assigned_project]
        ) id
        where id is not null and id is distinct from m.project
          and id is distinct from m.assigned_project
      )
    from family f join history_sessions m on m.owner=${owner} and m.session=f.main
    where h.owner=${owner} and h.session=f.session and f.session<>f.main and not h.purged
      and ((h.project,h.assigned_project) is distinct from (m.project,m.assigned_project)
        or not h.previous_projects @> m.previous_projects)`;
});

export const joinConversation = Effect.fnUntraced(function* (owner: UserId, session: Session) {
  const sql = yield* SqlClient.SqlClient;
  const main = yield* findMainSession(owner, session);

  yield* sql`update history_sessions set assigned_project=moved.project
    from (
      select child.machine,min(child.assigned_project) as project
      from history_sessions child join history_sessions joined
        on joined.owner=child.owner and joined.session=child.parent and joined.machine=child.machine
      where child.owner=${owner} and child.parent=${session}
      group by child.machine
    ) moved
    where owner=${owner} and session=${main} and assigned_project is null
      and moved.project is not null and history_sessions.machine=moved.machine`;

  yield* shareProjectWithSubagents(owner, [main]);
});
