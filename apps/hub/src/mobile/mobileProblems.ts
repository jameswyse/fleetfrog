import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { localWorkPageSize } from "@fleetfrog/protocol/dashboard/localWork";
import { MobileProblemV1 } from "@fleetfrog/protocol/dashboard/mobileV1";

import { isoTime } from "../history/sessionHeader.ts";
import { transaction } from "../persistence/transaction.ts";
import { problemsIn } from "../projects/projectProblems.ts";
import { ProjectStore } from "../projects/projectStore.ts";
import { projectAccess } from "../projects/recordAccess.ts";

const decodeProblems = Schema.decodeUnknownEffect(
  Schema.Tuple([
    Schema.Struct({
      problems: Schema.Int,
      openProblems: Schema.Int,
      workarounds: Schema.Int,
      total: Schema.Int,
      rows: Schema.Array(MobileProblemV1),
    }),
  ]),
);

export const problemPage = Effect.fnUntraced(function* (
  projectId: string,
  status: "all" | "open" | "fixed" | "dismissed" | "workarounds",
  page: number,
  limit = localWorkPageSize,
) {
  yield* ProjectStore.use((store) => store.requireReady);
  const { owner } = yield* projectAccess(projectId, "read");
  const sql = yield* SqlClient.SqlClient;

  const selected =
    status === "all"
      ? sql`true`
      : status === "workarounds"
        ? sql`workaround is not null`
        : sql`status=${status}`;

  const [result] = yield* sql`with ${problemsIn(sql, { owner, projectId })},
    slice as (
      select problem as id,title,description,workaround,combined as reports,status,latest,
        case status when 'open' then 0 when 'dismissed' then 1 else 2 end as position
      from problems where ${selected}
      order by position,reports desc,latest desc
      limit ${limit} offset ${page * localWorkPageSize}
    )
    select count(*)::int as problems,
      count(*) filter (where status='open')::int as "openProblems",
      count(*) filter (where workaround is not null)::int as workarounds,
      count(*) filter (where ${selected})::int as total,
      (select coalesce(json_agg(json_build_object(
        'id',s.id,'title',s.title,'description',s.description,'workaround',s.workaround,
        'reports',s.reports,'status',s.status,'reportedAt',${isoTime(sql, sql`e.recorded_at`)}
      ) order by s.position,s.reports desc,s.latest desc),'[]')
      from slice s join entries e on e.sequence=s.latest) as rows
    from problems`.pipe(Effect.flatMap(decodeProblems));

  return result;
}, transaction);
