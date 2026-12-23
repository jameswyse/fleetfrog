import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { SessionCost, SessionOutline } from "@fleetfrog/protocol/domain/history";

import { readableBy, type HistoryReader } from "../history/visibleHistory.ts";
import { pricedUsage } from "./pricedUsage.ts";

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

export const sessionTotals = Effect.fnUntraced(function* (
  reader: HistoryReader,
  session: typeof SessionId.Type,
) {
  const sql = yield* SqlClient.SqlClient;

  const [{ known, complete, counted, events }] = yield* sql`with recursive family as (
      select s.session,s.counted,s.usage_unresolved,s.events from retained_history_sessions s
      where ${readableBy(sql, reader, "s")} and s.session=${session}
      union
      select s.session,s.counted,s.usage_unresolved,s.events from retained_history_sessions s
      join family f on s.parent=f.session where ${readableBy(sql, reader, "s")}
    )
    select sum(u.cost)::double precision as known,
      coalesce(bool_and(f.counted and not f.usage_unresolved),false) and coalesce(sum(u.unpriced),0)=0 as complete,
      coalesce(bool_and(f.counted),false) as counted,
      (select coalesce(sum(events),0)::integer from family) as events
    from family f left join (${pricedUsage(sql)}) u
      on u.owner=${reader.owner} and u.session=f.session`.pipe(Effect.flatMap(decodeTotals));

  return { events, counted, cost: known === null ? null : { known, complete } };
});
