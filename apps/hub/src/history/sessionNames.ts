import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { mostNamesRead, NamedSession } from "@fleetfrog/protocol/dashboard/foundNames";

import { isoTime } from "./sessionHeader.ts";
import { readableBy } from "./visibleHistory.ts";

import type { Statement } from "effect/sql";

import type { SessionId } from "@fleetfrog/protocol/domain/history";
import type { UserId } from "@fleetfrog/protocol/domain/user";

import type { TitleMatch } from "../names/titleMatch.ts";

const mostChecked = 100;
const mostComparedNearly = 2000;

const decodeSessions = Schema.decodeUnknownEffect(Schema.Array(NamedSession));

const selectSessions = Effect.fnUntraced(function* (
  owner: UserId,
  { chosen, order }: Record<"chosen" | "order", Statement.Fragment>,
) {
  const sql = yield* SqlClient.SqlClient;

  return yield* sql`select s.session,s.title,s.project,s.tool,${isoTime(sql, sql`s.active_at`)} as "activeAt"
    from retained_history_sessions s
    where ${readableBy(sql, { owner, projects: "all" }, "s")} and ${chosen}
    order by ${order} limit ${mostNamesRead}`.pipe(Effect.flatMap(decodeSessions));
});

const isShownAlone = (sql: SqlClient.SqlClient, session: string) =>
  sql`${sql(session)}.parent is null and ${sql(session)}.copy_of is null`;

export const findSessions = Effect.fnUntraced(function* (
  owner: UserId,
  { nearly, matches, begins }: TitleMatch,
) {
  const sql = yield* SqlClient.SqlClient;

  const titled = sql`
    select h.session,h.title,h.active_at from history_sessions h
    where h.owner=${owner} and not h.purged and ${isShownAlone(sql, "h")}
      and not exists(select 1 from history_threads t
        where t.owner=h.owner and t.session=h.session and t.current and t.title is not null)
    union all
    select coalesce(c.copy_of,c.session),t.title,c.active_at
    from history_threads t join history_sessions c using(owner,session)
    where t.owner=${owner} and t.current and not c.purged`;

  const compared = nearly
    ? sql`${titled} order by active_at desc nulls last limit ${mostComparedNearly}`
    : titled;

  return yield* selectSessions(owner, {
    chosen: sql`${isShownAlone(sql, "s")} and ${matches(sql`s.title`)} and s.session=any(array(
      select t.session from (${compared}) t where ${matches(sql`t.title`)}
      order by ${begins(sql`t.title`)} desc,t.active_at desc nulls last limit ${mostChecked}))`,
    order: sql`${begins(sql`s.title`)} desc,s.active_at desc nulls last`,
  });
});

export const readNamedSessions = Effect.fnUntraced(function* (
  owner: UserId,
  sessions: ReadonlyArray<typeof SessionId.Type>,
) {
  const sql = yield* SqlClient.SqlClient;

  return yield* selectSessions(owner, {
    chosen: sql`s.session=any(${sessions}::uuid[])`,
    order: sql`s.session`,
  });
});
