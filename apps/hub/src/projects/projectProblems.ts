import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { Conflict, CurrentCaller, Denied } from "@fleetfrog/protocol/dashboard/clientRpcs";
import { mostNamesRead, NamedProblem } from "@fleetfrog/protocol/dashboard/foundNames";
import {
  OpenProblems,
  ProjectProblem,
  RankedProblems,
  RecordReceipt,
  type ProblemClosing,
  type ProblemReport,
} from "@fleetfrog/protocol/projects";

import { requireOwner } from "../client/clientAuthenticationLive.ts";
import { isoTime } from "../history/sessionHeader.ts";
import { transaction } from "../persistence/transaction.ts";
import { ProjectStore } from "./projectStore.ts";
import { projectAccess, recordChange, write } from "./recordAccess.ts";
import { recordSource } from "./recordSource.ts";

import type { Statement } from "effect/sql";

import type { UserId } from "@fleetfrog/protocol/domain/user";

import type { TitleMatch } from "../names/titleMatch.ts";

interface Scope {
  readonly owner: string;
  readonly projectId?: string;
}

export const isReport = (sql: SqlClient.SqlClient, row: string) =>
  sql`(${sql(row)}.kind='problem' and (${sql(row)}.replaces is null or ${sql(row)}.recorded_by is not null))`;

export const problemsIn = (sql: SqlClient.SqlClient, { owner, projectId }: Scope) => sql`
  entries as (
    select *,${isReport(sql, "r")} as reported from project_records r where owner=${owner}
      ${projectId === undefined ? sql`` : sql`and project_id=${projectId}`}
      and title is not null and kind in ('problem','fixed','dismissed')
  ),
  problems as (
    select p.project_id,p.series,p.problem,p.title,p.reports,p.reported,p.workaround,p.cost,closing.record_id as closing,
      coalesce(p.fixed<p.reported,false) as came_back,coalesce(closing.kind,'open') as status
    from (
      select project_id,series,(array_agg(record_id order by sequence))[1] as problem,
        count(*) filter(where reported)::integer as reports,
        max(sequence) filter(where reported) as reported,
        max(sequence) filter(where kind<>'problem') as closed,
        min(sequence) filter(where kind='fixed') as fixed,
        (array_agg(title order by sequence desc))[1] as title,
        (array_agg(workaround order by sequence desc)
          filter(where workaround is not null or (kind='problem' and not reported)))[1] as workaround,
        (array_agg(cost order by sequence desc) filter(where cost is not null))[1] as cost
      from entries group by project_id,series
    ) p left join entries closing on closing.sequence=p.closed
      and (closing.kind='dismissed' or closing.sequence>p.reported)
  )`;

const problemFields = (sql: SqlClient.SqlClient, source: Statement.Fragment) => sql`
    p.problem as "problemId",p.title,p.workaround,p.cost,p.status,p.came_back as "cameBack",p.reports,
      ${isoTime(sql, sql`latest.recorded_at`)} as "reportedAt",latest.recorded_by as "reportedBy",
      (select source from (
        select ${source} as source,r.sequence from entries r where r.series=p.series and r.project_id=p.project_id and r.kind='problem'
      ) linked where source is not null order by sequence desc limit 1) as source,
      (select json_build_object('recordId',c.record_id,'note',c.explanation,
        'closedAt',${isoTime(sql, sql`c.recorded_at`)},'closedBy',c.recorded_by)
        from entries c where c.record_id=p.closing) as closing`;

export const readProblems = Effect.fn("Problems.read")(function* ({
  projectId,
}: {
  projectId: string;
}) {
  yield* ProjectStore.use((store) => store.requireReady);
  const caller = yield* projectAccess(projectId, "read");
  const { owner } = caller;
  const sql = yield* SqlClient.SqlClient;

  const source = yield* recordSource(caller);

  return yield* sql`with ${problemsIn(sql, { owner, projectId })}
    select ${problemFields(sql, source)}
    from problems p join entries latest on latest.sequence=p.reported
    order by p.reports desc,p.reported desc`.pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(Schema.Array(ProjectProblem))),
  );
}, transaction);

const decodeRanked = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({ ...RankedProblems.fields.problems.value.fields, total: Schema.Int }),
  ),
);

export const readRankedProblems = Effect.fn("Problems.ranked")(function* ({
  limit,
}: {
  limit: number;
}) {
  const store = yield* ProjectStore;
  yield* store.requireReady;
  const caller = yield* CurrentCaller;
  const { owner } = caller;
  const allowed = yield* caller.projects;

  if (allowed !== "all" && allowed.length === 0) {
    return { problems: [], more: 0 };
  }

  const sql = yield* SqlClient.SqlClient;
  const source = yield* recordSource(caller);
  const selected = allowed === "all" ? sql`true` : sql.in("p.project_id", allowed);

  const rows = yield* sql`with ${problemsIn(sql, { owner })}, ranked as (
      select p.*,project.saved::jsonb->>'name' as "projectName",count(*) over()::int as total
      from problems p join projects project on project.owner=${owner} and project.project_id=p.project_id
      where p.status='open' and project.saved is not null and ${selected}
      order by p.reports desc,p.reported desc limit ${limit}
    )
    select ${problemFields(sql, source)},p.project_id as "projectId",p."projectName",p.total
    from ranked p join entries latest on latest.sequence=p.reported
    order by p.reports desc,p.reported desc`.pipe(Effect.flatMap(decodeRanked));

  return {
    problems: rows.map(({ total: _, ...problem }) => problem),
    more: (rows[0]?.total ?? 0) - rows.length,
  };
}, transaction);

export const countOpenProblems = Effect.fn("Problems.countOpen")(function* () {
  yield* ProjectStore.use((store) => store.requireReady);
  const { owner } = yield* requireOwner;
  const sql = yield* SqlClient.SqlClient;

  return yield* sql`with ${problemsIn(sql, { owner })}
    select project_id as "projectId",count(*)::integer as problems
    from problems where status='open' group by project_id`.pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(OpenProblems)),
  );
}, transaction);

export const findOpenProblems = Effect.fnUntraced(function* (
  owner: UserId,
  { matches, closestFirst }: TitleMatch,
) {
  yield* ProjectStore.use((store) => store.requireReady);
  const sql = yield* SqlClient.SqlClient;

  return yield* sql`with ${problemsIn(sql, { owner })}
    select p.problem,p.title,p.project_id as project from problems p
    where p.status='open' and ${matches(sql`p.title`)}
    order by ${closestFirst(sql`p.title`)},p.reported desc limit ${mostNamesRead}`.pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(Schema.Array(NamedProblem))),
  );
});

interface Entry extends Omit<ProblemReport, "problem"> {
  readonly kind: "problem" | ProblemClosing["as"];
  readonly problem?: string;
  readonly note?: string;
}

const changes = {
  problem: "ProblemReported",
  edit: "ProblemEdited",
  fixed: "ProblemFixed",
  dismissed: "ProblemDismissed",
} as const;

const addEntry = Effect.fnUntraced(function* (entry: Entry) {
  const { projectId, commandId, kind } = entry;
  const { problem = null, title = null, workaround = null, cost = null, note = null } = entry;
  const caller = yield* projectAccess(projectId, "write");
  const { owner } = caller;
  const grant = caller._tag === "Grant" ? caller.id : null;
  const sql = yield* SqlClient.SqlClient;

  const editing = kind === "problem" && problem !== null;

  if ((kind === "dismissed" || (editing && title !== null)) && caller._tag !== "Owner") {
    return yield* new Denied();
  }

  const [existing] = yield* sql`select record_id as "recordId",
    title is not null and kind=${kind} and replaces is not distinct from ${problem}
    and (${title}::text is null or title=${title}) and explanation is not distinct from ${note}
    and workaround is not distinct from ${workaround} and cost is not distinct from ${cost}
    and recorded_by is not distinct from ${grant} as matches
    from project_records where owner=${owner} and project_id=${projectId} and command_id=${commandId}`;

  if (existing && !existing.matches) {
    return yield* new Conflict();
  }

  const mustBeOpen = kind === "problem" ? sql`` : sql`and p.status='open'`;

  const series = problem
    ? sql`coalesce(${title}::text,p.title),p.series from entries r join problems p on p.series=r.series
        where r.record_id=${problem} and r.kind='problem' ${mustBeOpen}`
    : sql`${title},gen_random_uuid()`;

  const [saved] = existing
    ? [existing]
    : yield* sql`with ${problemsIn(sql, { owner, projectId })}
      insert into project_records
      (owner,project_id,command_id,recorded_by,kind,replaces,explanation,workaround,cost,title,series)
      select ${owner},${projectId},${commandId},${grant}::uuid,${kind},${problem}::uuid,${note},${workaround},${cost},${series}
      returning record_id as "recordId"`;

  if (!saved) {
    return yield* new Conflict();
  }

  if (!existing) {
    const change = editing && caller._tag === "Owner" ? "edit" : kind;

    yield* recordChange(caller, projectId, changes[change]);
  }

  return yield* Schema.decodeUnknownEffect(RecordReceipt)({
    projectId,
    commandId,
    recordId: saved.recordId,
    status: existing ? "Unchanged" : "Recorded",
  });
});

export const reportProblem = Effect.fn("Problems.report")(
  (report: ProblemReport) => addEntry({ ...report, kind: "problem" }),
  write,
);

export const closeProblem = Effect.fn("Problems.close")(
  ({ as, ...closing }: ProblemClosing) => addEntry({ ...closing, kind: as }),
  write,
);
