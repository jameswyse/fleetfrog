import { Effect, Schema, Struct } from "effect";
import { SqlClient } from "effect/sql";

import { localWorkPageSize } from "@fleetfrog/protocol/dashboard/localWork";
import { MobileProblemV1 } from "@fleetfrog/protocol/dashboard/mobileV1";

import { isoTime } from "../history/sessionHeader.ts";
import { transaction } from "../persistence/transaction.ts";
import { problemsIn } from "../projects/projectProblems.ts";
import { ProjectStore } from "../projects/projectStore.ts";
import { projectAccess } from "../projects/recordAccess.ts";
import { mobileBlocks } from "./mobileMarkdown.ts";

export function problemBlocks(description: string | null | undefined, workaround: string | null) {
  return {
    descriptionBlocks: description ? (mobileBlocks(description).blocks ?? []) : [],
    workaroundBlocks: workaround ? (mobileBlocks(workaround).blocks ?? []) : [],
  };
}

const decodeProblems = Schema.decodeUnknownEffect(
  Schema.Tuple([
    Schema.Struct({
      problems: Schema.Int,
      openProblems: Schema.Int,
      workarounds: Schema.Int,
      total: Schema.Int,
      rows: Schema.Array(
        MobileProblemV1.mapFields(Struct.omit(["descriptionBlocks", "workaroundBlocks"])),
      ),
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

  const source = status === "workarounds" ? sql`workarounds` : sql`problems`;
  const selected = status === "all" || status === "workarounds" ? sql`true` : sql`status=${status}`;

  const [result] = yield* sql`with ${problemsIn(sql, { owner, projectId })},
    workarounds as (
      select d.problem,d.title,d.description,d.workaround,p.status,
        case when d.merged_into is null then p.combined else d.reports end as combined,
        case when d.merged_into is null then p.latest else d.reported end as latest
      from individual d join problems p on p.project_id=d.project_id and p.series=coalesce(d.merged_into,d.series)
      where d.workaround is not null
    ),
    slice as (
      select problem as id,title,description,workaround,combined as reports,status,latest,
        case status when 'open' then 0 when 'dismissed' then 1 else 2 end as position
      from ${source} where ${selected}
      order by position,reports desc,latest desc
      limit ${limit} offset ${page * localWorkPageSize}
    )
    select count(*)::int as problems,
      count(*) filter (where status='open')::int as "openProblems",
      (select count(*)::int from workarounds) as workarounds,
      (select count(*)::int from ${source} where ${selected}) as total,
      (select coalesce(json_agg(json_build_object(
        'id',s.id,'title',s.title,'description',s.description,'workaround',s.workaround,
        'reports',s.reports,'status',s.status,'reportedAt',${isoTime(sql, sql`e.recorded_at`)}
      ) order by s.position,s.reports desc,s.latest desc),'[]')
      from slice s join entries e on e.sequence=s.latest) as rows
    from problems`.pipe(Effect.flatMap(decodeProblems));

  return {
    ...result,
    rows: result.rows.map((row) => ({ ...row, ...problemBlocks(row.description, row.workaround) })),
  };
}, transaction);
