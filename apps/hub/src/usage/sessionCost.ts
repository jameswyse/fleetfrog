import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { SessionCost } from "@fleetfrog/protocol/domain/history";

import { readableBy, type HistoryReader } from "../history/visibleHistory.ts";
import { pricedUsage } from "./pricedUsage.ts";

import type { SessionId } from "@fleetfrog/protocol/domain/history";

const decodeCost = Schema.decodeUnknownEffect(
  Schema.Tuple([
    Schema.Struct({
      known: Schema.NullOr(SessionCost.fields.known),
      complete: SessionCost.fields.complete,
    }),
  ]),
);

export const sessionCost = Effect.fnUntraced(function* (
  reader: HistoryReader,
  session: typeof SessionId.Type,
) {
  const sql = yield* SqlClient.SqlClient;

  const [{ known, complete }] = yield* sql`with recursive family as (
      select s.session,s.counted,s.usage_unresolved from retained_history_sessions s
      where ${readableBy(sql, reader, "s")} and s.session=${session}
      union
      select s.session,s.counted,s.usage_unresolved from retained_history_sessions s
      join family f on s.parent=f.session where ${readableBy(sql, reader, "s")}
    )
    select sum(u.cost)::double precision as known,
      coalesce(bool_and(f.counted and not f.usage_unresolved),false) and coalesce(sum(u.unpriced),0)=0 as complete
    from family f left join (${pricedUsage(sql)}) u
      on u.owner=${reader.owner} and u.session=f.session`.pipe(Effect.flatMap(decodeCost));

  return known === null ? null : { known, complete };
});
