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

const decodeUsage = Schema.decodeUnknownEffect(RepositoryHistory.cases.Usage.fields.cells);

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
  const reader = { owner, projects: "all" as const };
  const visible = yield* visibleHistory(reader);
  const inRepo = sql`${visible} and s.repository is not null`;

  if (view._tag === "Activity") {
    const cells = yield* sql`select distinct on (s.repository,s.machine)
        s.repository,s.machine,s.session,s.title,s.tool,${isoTime(sql, sql`s.active_at`)} as "activeAt"
      from retained_history_sessions s where ${inRepo} and not exists(
        select 1 from retained_history_sessions p where p.owner=s.owner and p.session=s.parent)
      order by s.repository,s.machine,s.active_at desc nulls last,s.session`.pipe(
      Effect.flatMap(decodeActivity),
    );

    return { _tag: view._tag, cells };
  }

  const cells = yield* sql`select s.repository,s.machine,count(distinct u.session)::int as sessions,
      sum(u.cost)::double precision as cost,coalesce(sum(u.unpriced),0)::double precision as unpriced,
      bool_or(not s.counted) as counting
    from retained_history_sessions s
    left join (${pricedUsage(sql)}) u on u.owner=s.owner and u.session=s.session and ${usagePeriod(sql, view)}
    where ${inRepo} and (u.session is not null or not s.counted)
    group by s.repository,s.machine`.unprepared.pipe(Effect.flatMap(decodeUsage));

  return { _tag: view._tag, cells };
});
