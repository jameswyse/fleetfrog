import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { Denied } from "@fleetfrog/protocol/dashboard/clientRpcs";
import { CurrentViewer } from "@fleetfrog/protocol/dashboard/rpcs";
import {
  RepositoryHistory,
  type RepositoryHistoryRead,
} from "@fleetfrog/protocol/domain/repositoryHistory";

import { pricedUsage, usagePeriod } from "../usage/pricedUsage.ts";
import { checkHistoryAccess } from "./manageHistory.ts";
import { isoTime } from "./sessionHeader.ts";
import { visibleHistory } from "./visibleHistory.ts";

const decodeActivity = Schema.decodeUnknownEffect(RepositoryHistory.cases.Activity.fields.cells);

const decodeUsage = Schema.decodeUnknownEffect(
  Schema.Tuple([
    Schema.Struct({
      cells: RepositoryHistory.cases.Usage.fields.cells,
      uncounted: RepositoryHistory.cases.Usage.fields.uncounted,
    }),
  ]),
);

export const readRepositoryHistory = Effect.fn("readRepositoryHistory")(function* ({
  owner,
  view,
}: RepositoryHistoryRead) {
  const viewer = yield* CurrentViewer;

  if (viewer._tag !== "SignedIn" || viewer.userId !== owner) {
    return yield* new Denied();
  }

  yield* checkHistoryAccess();
  const sql = yield* SqlClient.SqlClient;
  const visible = yield* visibleHistory({ owner, projects: "all" });
  const inRepo = sql`${visible} and s.repository is not null`;

  if (view._tag === "Activity") {
    const cells = yield* sql`select distinct on (s.repository,s.machine)
        s.repository,s.machine,s.session,s.title,s.tool,${isoTime(sql, sql`s.active_at`)} as "activeAt"
      from retained_history_sessions s where ${inRepo}
      order by s.repository,s.machine,s.active_at desc nulls last,s.session`.pipe(
      Effect.flatMap(decodeActivity),
    );

    return { _tag: view._tag, cells };
  }

  const [usage] = yield* sql`with cells as (
      select s.repository,s.machine,count(distinct s.session) as sessions,
        sum(u.cost) as cost,sum(u.unpriced) as unpriced
      from (${pricedUsage(sql)}) u join retained_history_sessions s using(owner,session)
      where ${inRepo} and ${usagePeriod(sql, view)}
      group by s.repository,s.machine
    )
    select coalesce(json_agg(cells),'[]') as cells,
      (select count(*)::int from retained_history_sessions s where ${inRepo} and not s.counted) as uncounted
    from cells`.unprepared.pipe(Effect.flatMap(decodeUsage));

  return { _tag: view._tag, ...usage };
});
