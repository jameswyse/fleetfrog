import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { FailedCalls } from "@fleetfrog/protocol/domain/activityReport";

import { callSummary } from "../callSummary.ts";
import { failureDetails } from "./failureDetails.ts";

import type { Statement } from "effect/sql";

interface ChosenFailures {
  readonly from: Statement.Fragment;
  readonly areChosen: Statement.Fragment;
}

const decodeReasons = Schema.decodeUnknownEffect(FailedCalls.fields.reasons.schema);

export const readFailureReasons = Effect.fnUntraced(function* ({
  from,
  areChosen,
}: ChosenFailures) {
  const sql = yield* SqlClient.SqlClient;

  return yield* sql`with newest as (
      select distinct on (c.reason) s.owner,s.session,c.ordinal,c.tool,c.reason,
        count(*) over (partition by c.reason)::int as calls
      from ${from} where ${areChosen}
      order by c.reason,c.at desc,c.session desc,c.ordinal desc
    )
    select c.reason,c.calls,json_build_object('session',c.session,'ordinal',c.ordinal,
      'tool',c.tool,'input',${callSummary(sql)},'output',result.output) as example
    from newest c join history_events e using(owner,session,ordinal)
      ${failureDetails(sql, { opening: 80, ending: 120 })}
    order by c.reason is null,c.calls desc,c.reason`.pipe(Effect.flatMap(decodeReasons));
});
