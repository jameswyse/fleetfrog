import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { SessionCost } from "@fleetfrog/protocol/domain/history";

import { pricedUsage } from "./pricedUsage.ts";
import { totalsBy, usageRows } from "./usageTotals.ts";

import type { ModelResponse } from "./modelResponses.ts";

const decodeCosts = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      group: Schema.Int,
      known: Schema.NullOr(SessionCost.fields.known),
      complete: SessionCost.fields.complete,
    }),
  ),
);

export const responseCosts = Effect.fnUntraced(function* <Response extends ModelResponse>(
  responses: readonly Response[],
  groupOf: (response: Response) => number,
) {
  const sql = yield* SqlClient.SqlClient;
  const usage = sql`(${usageRows(sql, totalsBy(responses, groupOf), sql`integer`)}) u`;

  const costs = yield* sql`select p."group",sum(p.cost)::double precision as known,
      sum(p.unpriced)=0 as complete
    from (${pricedUsage(sql, usage)}) p group by p."group"`.pipe(Effect.flatMap(decodeCosts));

  return new Map(costs.map(({ group, known, complete }) => [group, { known, complete }]));
});
