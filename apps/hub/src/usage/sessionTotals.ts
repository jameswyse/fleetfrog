import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { SessionCost, SessionOutline } from "@fleetfrog/protocol/domain/history";

import { readableBy, type HistoryReader } from "../history/visibleHistory.ts";
import { pricedUsage } from "./pricedUsage.ts";

import type { Statement } from "effect/sql";

import type { SessionId } from "@fleetfrog/protocol/domain/history";

const decodeTotals = Schema.decodeUnknownEffect(
  Schema.Tuple([
    Schema.Struct({
      known: Schema.NullOr(SessionCost.fields.known),
      complete: SessionCost.fields.complete,
      counted: SessionOutline.fields.counted,
      events: SessionOutline.fields.eventsWithSubagents,
    }),
  ]),
);

export function familyTotals(
  sql: SqlClient.SqlClient,
  reader: HistoryReader,
  chosen: Statement.Fragment,
) {
  return sql`with recursive family as (
      select s.session as root,s.session,s.counted,s.usage_unresolved,s.events
      from retained_history_sessions s where ${readableBy(sql, reader, "s")} and ${chosen}
      union
      select f.root,s.session,s.counted,s.usage_unresolved,s.events from retained_history_sessions s
      join family f on s.parent=f.session where ${readableBy(sql, reader, "s")}
    ), spent as (
      select u.session,sum(u.cost) as cost,sum(u.unpriced) as unpriced from (${pricedUsage(sql)}) u
      where u.owner=${reader.owner} and u.session in (select session from family) group by u.session
    )
    select f.root as session,sum(u.cost)::double precision as known,
      bool_and(f.counted and not f.usage_unresolved) and coalesce(sum(u.unpriced),0)=0 as complete,
      bool_and(f.counted) as counted,sum(f.events)::integer as events
    from family f left join spent u using(session) group by f.root`;
}

export const sessionTotals = Effect.fnUntraced(function* (
  reader: HistoryReader,
  session: typeof SessionId.Type,
) {
  const sql = yield* SqlClient.SqlClient;

  const [{ known, complete, counted, events }] = yield* familyTotals(
    sql,
    reader,
    sql`s.session=${session}`,
  ).pipe(Effect.flatMap(decodeTotals));

  return { events, counted, cost: known === null ? null : { known, complete } };
});
