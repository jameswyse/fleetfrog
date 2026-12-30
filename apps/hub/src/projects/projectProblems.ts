import { Effect, Equal, Schema, Struct } from "effect";
import { SqlClient } from "effect/sql";

import { Conflict, CurrentCaller, Denied } from "@fleetfrog/protocol/dashboard/clientRpcs";
import { mostNamesRead, NamedProblem } from "@fleetfrog/protocol/dashboard/foundNames";
import {
  OpenProblems,
  problemLimits,
  ProjectProblem,
  RankedProblems,
  UpdateVersion,
  type PostProblemUpdate,
  type UpdateTarget,
  RecordReceipt,
  type ProblemClosing,
  type ProblemMerge,
  type ProblemReport,
  type ProblemQuery,
  type RecordTarget,
} from "@fleetfrog/protocol/projects";

import { requireOwner } from "../client/clientAuthenticationLive.ts";
import { reportedOrigin } from "../history/reportedOrigin.ts";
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
  readonly projectId?: string | undefined;
}

const isReport = (sql: SqlClient.SqlClient, row: string) =>
  sql`(${sql(row)}.kind='problem' and not ${sql(row)}.problem_edit and (${sql(row)}.replaces is null or ${sql(row)}.recorded_by is not null))`;

export const problemsIn = (sql: SqlClient.SqlClient, { owner, projectId }: Scope) => sql`
  entries as (
    select *,${isReport(sql, "r")} as reported from project_records r where owner=${owner}
      ${projectId === undefined ? sql`` : sql`and project_id=${projectId}`}
      and title is not null and kind in ('problem','fixed','dismissed')
  ),
  individual as (
    select p.project_id,p.series,p.merged_into,p.problem,p.title,p.reports,p.reported,p.description,p.workaround,p.cost,closing.record_id as closing,
      coalesce(p.fixed<p.reported,false) as came_back,coalesce(closing.kind,'open') as status
    from (
      select project_id,series,merged_into,(array_agg(record_id order by sequence))[1] as problem,
        count(*) filter(where reported)::integer as reports,
        max(sequence) filter(where reported) as reported,
        max(sequence) filter(where kind<>'problem') as closed,
        min(sequence) filter(where kind='fixed') as fixed,
        (array_agg(title order by sequence desc))[1] as title,
        (array_agg(description order by sequence desc)
          filter(where description is not null or (kind='problem' and not reported)))[1] as description,
        (array_agg(workaround order by sequence desc)
          filter(where workaround is not null or (kind='problem' and not reported)))[1] as workaround,
        (array_agg(cost order by sequence desc) filter(where cost is not null))[1] as cost
      from entries group by project_id,series,merged_into
    ) p left join entries closing on closing.sequence=p.closed
      and (closing.kind='dismissed' or closing.sequence>p.reported)
  ),
  problems as (
    select i.*,totals.combined,totals.latest
    from individual i join (
      select project_id,coalesce(merged_into,series) as series,
        sum(reports)::integer as combined,max(reported) as latest
      from individual group by project_id,coalesce(merged_into,series)
    ) totals using(project_id,series) where i.merged_into is null
  )`;

const problemSource = (
  sql: SqlClient.SqlClient,
  source: Statement.Fragment,
  row: "p" | "d",
  combined = false,
) => sql`
  (select case when sequence=${sql(row)}.${sql(combined ? "latest" : "reported")} then source::jsonb
    else source::jsonb || '{"earlierReport":true}' end from (
    select ${source} as source,r.sequence from entries r
    where ${combined ? sql`coalesce(r.merged_into,r.series)` : sql`r.series`}=${sql(row)}.series and r.project_id=${sql(row)}.project_id and r.kind='problem'
  ) linked where source is not null order by sequence desc limit 1)`;

const problemClosing = (
  sql: SqlClient.SqlClient,
  row: string,
  { source, reported }: Effect.Success<ReturnType<typeof recordSource>>,
) => sql`(select json_build_object('recordId',r.record_id,'note',r.explanation,
        'closedAt',${isoTime(sql, sql`r.recorded_at`)},'closedBy',r.recorded_by,
        'source',${source},'reportedOrigin',${reported("r")})
        from entries r where r.record_id=${sql(row)}.closing)`;

const problemFields = (
  sql: SqlClient.SqlClient,
  { source, reported }: Effect.Success<ReturnType<typeof recordSource>>,
  recent: boolean,
) => {
  const updates = sql`from project_records u where u.owner=latest.owner and u.project_id=p.project_id
    and coalesce(u.merged_into,u.series)=p.series and u.kind='update' and u.title is not null`;

  return sql`
    (select count(*)::int ${updates}) as "updateCount",
    array(select json_build_object('updateId',r.record_id,'version',r.update_version,'text',r.title,
      'author',r.recorded_by,'createdAt',${isoTime(sql, sql`r.recorded_at`)},'source',${source},'reportedOrigin',${reported("r")})
      from (select u.* ${updates} order by u.sequence desc ${recent ? sql`limit 1` : sql``}) r
      order by r.sequence) as updates,
    p.problem as "problemId",p.title,p.description,p.workaround,p.cost,p.status,p.came_back as "cameBack",p.combined as reports,
      ${isoTime(sql, sql`latest.recorded_at`)} as "reportedAt",latest.recorded_by as "reportedBy",${reported("latest")} as "reportedOrigin",
      ${problemSource(sql, source, "p", true)} as source,
      case when p.combined>p.reports then json_build_object(
        'reportedAt',${isoTime(sql, sql`primary_report.recorded_at`)},'reportedBy',primary_report.recorded_by,'reportedOrigin',${reported("primary_report")},
        'source',${problemSource(sql, source, "p")}) end as kept,
      case when p.combined=p.reports then '{}'::json[] else array(select json_build_object('problemId',d.problem,'title',d.title,'reports',d.reports,
          'cost',d.cost,'status',d.status,'cameBack',d.came_back,'closing',${problemClosing(sql, "d", { source, reported })},
          'reportedAt',${isoTime(sql, sql`report.recorded_at`)},'description',d.description,'workaround',d.workaround,'reportedBy',report.recorded_by,'reportedOrigin',${reported("report")},'source',${problemSource(sql, source, "d")})
        from individual d join entries report on report.sequence=d.reported
        where d.project_id=p.project_id and d.merged_into=p.series order by d.reported desc) end as merged,
      ${problemClosing(sql, "p", { source, reported })} as closing`;
};

export const readProblems = Effect.fn("Problems.read")(function* ({
  projectId,
  recent = false,
}: {
  projectId: string;
  recent?: boolean;
}) {
  yield* ProjectStore.use((store) => store.requireReady);
  const caller = yield* projectAccess(projectId, "read");
  const { owner } = caller;
  const sql = yield* SqlClient.SqlClient;

  const source = yield* recordSource(caller);

  return yield* sql`with ${problemsIn(sql, { owner, projectId })}
    select ${problemFields(sql, source, recent)}
    from problems p join entries latest on latest.sequence=p.latest
    join entries primary_report on primary_report.sequence=p.reported
    order by p.combined desc,p.latest desc`.pipe(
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
  projectId,
  problem,
  status = projectId === undefined && problem === undefined ? "open" : undefined,
  sort = "most",
  search,
}: ProblemQuery) {
  const store = yield* ProjectStore;
  yield* store.requireReady;

  const caller =
    projectId === undefined ? yield* CurrentCaller : yield* projectAccess(projectId, "read");

  const { owner } = caller;
  const allowed = projectId === undefined ? yield* caller.projects : [projectId];

  if (allowed !== "all" && allowed.length === 0) {
    return { problems: [], more: 0 };
  }

  const sql = yield* SqlClient.SqlClient;
  const source = yield* recordSource(caller);
  const selected = allowed === "all" ? sql`true` : sql.in("p.project_id", allowed);
  const filter = status === undefined ? sql`` : sql`and p.status=${status}`;

  const targeted =
    problem === undefined
      ? sql``
      : sql`and exists (
    select 1 from entries d where d.record_id=${problem} and d.kind='problem'
      and d.project_id=p.project_id and coalesce(d.merged_into,d.series)=p.series)`;

  const term = search?.trim();

  const matches = !term
    ? sql``
    : sql`and (strpos(lower(project.saved::jsonb->>'name'),lower(${term}))>0 or exists (
    select 1 from individual d where d.project_id=p.project_id and coalesce(d.merged_into,d.series)=p.series
    and (strpos(lower(d.title),lower(${term}))>0 or strpos(lower(d.description),lower(${term}))>0 or strpos(lower(d.workaround),lower(${term}))>0)
  ))`;

  const groups =
    status === undefined
      ? sql`case p.status when 'open' then 0 when 'dismissed' then 1 else 2 end,`
      : sql``;

  const reports =
    sort === "latest"
      ? sql`latest.recorded_at desc,`
      : sort === "least"
        ? sql`p.combined asc,`
        : sql`p.combined desc,`;

  const order = sql`order by ${groups} ${reports} p.latest desc`;

  const rows = yield* sql`with ${problemsIn(sql, { owner, projectId })}, ranked as (
      select p.*,project.saved::jsonb->>'name' as "projectName",count(*) over()::int as total
      from problems p join projects project on project.owner=${owner} and project.project_id=p.project_id
      ${sort === "latest" ? sql`join entries latest on latest.sequence=p.latest` : sql``}
      where project.saved is not null and ${selected} ${filter} ${targeted} ${matches}
      ${order} limit ${limit}
    )
    select ${problemFields(sql, source, problem === undefined)},p.project_id as "projectId",p."projectName",p.total
    from ranked p join entries latest on latest.sequence=p.latest
    join entries primary_report on primary_report.sequence=p.reported
    ${order}`.pipe(Effect.flatMap(decodeRanked));

  return {
    problems: rows.map(({ total: _, ...row }) => row),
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
    select p.problem,p.title,p.project_id as project from individual p
    join problems kept on kept.project_id=p.project_id and kept.series=coalesce(p.merged_into,p.series)
    where kept.status='open' and ${matches(sql`p.title`)}
    order by ${closestFirst(sql`p.title`)},p.reported desc limit ${mostNamesRead}`.pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(Schema.Array(NamedProblem))),
  );
});

export const postProblemUpdate = Effect.fn("Problems.postUpdate")(function* ({
  projectId,
  commandId,
  problem,
  text,
}: PostProblemUpdate) {
  const caller = yield* projectAccess(projectId, "write");
  const { owner } = caller;
  const grant = caller._tag === "Grant" ? caller.id : null;
  const sql = yield* SqlClient.SqlClient;

  const [existing] =
    yield* sql`select record_id as "recordId", kind='update' and replaces=${problem}
    and title=${text} and recorded_by is not distinct from ${grant} as matches
    from project_records where owner=${owner} and project_id=${projectId} and command_id=${commandId}`;

  if (existing && !existing.matches) {
    return yield* new Conflict();
  }

  const [saved] = existing
    ? [existing]
    : yield* sql`
    insert into project_records(owner,project_id,command_id,recorded_by,reported_origin,kind,replaces,title,series)
    select owner,project_id,${commandId},${grant},${reportedOrigin(caller)},'update',record_id,${text},coalesce(merged_into,series)
    from project_records where owner=${owner} and project_id=${projectId} and record_id=${problem}
      and kind='problem' and title is not null
    returning record_id as "recordId"`;

  if (!saved) {
    return yield* new Conflict();
  }

  if (!existing) {
    yield* recordChange(caller, projectId, "ProblemUpdatePosted");
  }

  return yield* Schema.decodeUnknownEffect(RecordReceipt)({
    projectId,
    commandId,
    recordId: saved.recordId,
    status: existing ? "Unchanged" : "Recorded",
  });
}, write);

export const changeProblemUpdate = Effect.fn("Problems.changeUpdate")(function* (
  { projectId, updateId, version }: UpdateTarget,
  text: string | null,
) {
  const caller = yield* projectAccess(projectId, "write");
  const grant = caller._tag === "Grant" ? caller.id : null;
  const sql = yield* SqlClient.SqlClient;

  const [changed] = yield* sql`update project_records
    set title=${text},update_version=update_version+1,recorded_by=${text === null ? null : grant},
      reported_origin=case when ${text === null} then null else reported_origin end
    where owner=${caller.owner} and project_id=${projectId} and record_id=${updateId} and kind='update'
      and recorded_by is not distinct from ${grant} and title is not null and update_version=${version}
    returning record_id as "updateId",update_version as version`.pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(Schema.Array(UpdateVersion))),
  );

  if (!changed) {
    return yield* new Conflict();
  }

  yield* recordChange(
    caller,
    projectId,
    text === null ? "ProblemUpdateDeleted" : "ProblemUpdateEdited",
  );

  return changed;
}, write);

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

const addEntry = Effect.fnUntraced(function* (entry: Entry, edit: boolean = false) {
  const { projectId, commandId, kind } = entry;

  const {
    problem = null,
    title = null,
    description = null,
    workaround = null,
    cost = null,
    note = null,
  } = entry;

  const caller = yield* projectAccess(projectId, "write");
  const { owner } = caller;
  const grant = caller._tag === "Grant" ? caller.id : null;
  const sql = yield* SqlClient.SqlClient;

  const editing = kind === "problem" && problem !== null;

  if ((kind === "dismissed" || (editing && title !== null && !edit)) && caller._tag !== "Owner") {
    return yield* new Denied();
  }

  const keepDescription =
    editing && (edit || caller._tag === "Owner") && entry.description === undefined;

  const [existing] = yield* sql`select record_id as "recordId",
    title is not null and kind=${kind} and replaces is not distinct from ${problem}
    and (${title}::text is null or title=${title}) and explanation is not distinct from ${note}
    and (${keepDescription} or description is not distinct from ${description})
    and workaround is not distinct from ${workaround} and cost is not distinct from ${cost}
    and recorded_by is not distinct from ${grant} and problem_edit=${edit} as matches
    from project_records where owner=${owner} and project_id=${projectId} and command_id=${commandId}`;

  if (existing && !existing.matches) {
    return yield* new Conflict();
  }

  const mustBeOpen = kind === "problem" ? sql`` : sql`and p.status='open'`;

  const longTitle = title !== null && title.length > problemLimits.title;

  if (!existing && !problem && longTitle) {
    return yield* new Conflict();
  }

  const series = problem
    ? sql`${keepDescription ? sql`p.description` : sql`${description}`},coalesce(${title}::text,p.title),p.series from entries r join problems p on p.series=coalesce(r.merged_into,r.series)
        where r.record_id=${problem} and r.kind='problem' ${mustBeOpen}
        ${longTitle ? sql`and p.title=${title}` : sql``}
        ${caller._tag === "Owner" || edit ? sql`and r.merged_into is null` : sql``}`
    : sql`${description},${title},gen_random_uuid()`;

  const [saved] = existing
    ? [existing]
    : yield* sql`with ${problemsIn(sql, { owner, projectId })}
      insert into project_records
      (owner,project_id,command_id,recorded_by,reported_origin,kind,replaces,explanation,workaround,cost,problem_edit,description,title,series)
      select ${owner},${projectId},${commandId},${grant}::uuid,${reportedOrigin(caller)},${kind},${problem}::uuid,${note},${workaround},${cost},${edit},${series}
      returning record_id as "recordId"`;

  if (!saved) {
    return yield* new Conflict();
  }

  if (!existing) {
    const change = edit || (editing && caller._tag === "Owner") ? "edit" : kind;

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

export const editProblem = Effect.fn("Problems.edit")(
  (input: ProblemReport & { readonly title: string; readonly problem: string }) =>
    addEntry({ ...input, kind: "problem" }, true),
  write,
);

export const closeProblem = Effect.fn("Problems.close")(
  ({ as, ...closing }: ProblemClosing) => addEntry({ ...closing, kind: as }),
  write,
);

export const changeProblemMerge = Effect.fn("Problems.changeMerge")(function* (
  input: ProblemMerge & { readonly expectedOpenGroupSize?: number },
  action: "merge" | "separate",
) {
  const { projectId, problem, into, expectedOpenGroupSize } = input;
  const caller = yield* projectAccess(projectId, "write");
  const { owner } = caller;
  const sql = yield* SqlClient.SqlClient;

  const [pair] = yield* sql`with ${problemsIn(sql, { owner, projectId })}
    select d.series as duplicate,p.series as destination,d.merged_into as parent
    from individual d cross join problems p
    where d.problem=${problem} and p.problem=${into} and d.series<>p.series
    ${caller._tag === "Grant" || expectedOpenGroupSize !== undefined ? sql`and p.status='open' and (${action === "separate"} or d.status='open')` : sql``}
    ${expectedOpenGroupSize === undefined ? sql`` : sql`and 1+(select count(*) from individual where merged_into=d.series)=${expectedOpenGroupSize}`}`.pipe(
    Effect.flatMap(
      Schema.decodeUnknownEffect(
        Schema.Array(
          Schema.Struct({
            duplicate: Schema.String,
            destination: Schema.String,
            parent: Schema.NullOr(Schema.String),
          }),
        ),
      ),
    ),
  );

  if (!pair || (pair.parent !== null && pair.parent !== pair.destination)) {
    return yield* new Conflict();
  }

  const merging = action === "merge";

  if (merging === (pair.parent === null)) {
    yield* sql`update project_records set merged_into=${merging ? pair.destination : null}
      where owner=${owner} and project_id=${projectId}
        and (series=${pair.duplicate} or merged_into=${pair.duplicate})`;
    yield* recordChange(caller, projectId, merging ? "ProblemsMerged" : "ProblemSeparated");
  }

  return { projectId, problem, into };
}, write);

const deletions = {
  problem: "ProblemDeleted",
  fixed: "ProblemReopened",
  dismissed: "ProblemReopened",
} as const;

const decodeStates = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      kind: Schema.Literals(Struct.keys(deletions)),
      merged: Schema.Array(Schema.String),
      updates: Schema.Array(UpdateVersion),
      duplicate: Schema.Boolean,
      deleted: Schema.Boolean,
    }),
  ),
);

export const deleteProblemRecord = Effect.fn("Problems.deleteRecord")(function* (
  target: typeof RecordTarget.Type & {
    readonly merged?: ReadonlyArray<string>;
    readonly updates?: ReadonlyArray<UpdateVersion>;
  },
) {
  const caller = yield* requireOwner;
  const { owner } = caller;
  const { projectId, recordId } = target;
  yield* projectAccess(projectId, "write");
  const sql = yield* SqlClient.SqlClient;

  const [before] = yield* sql`select kind,title is null as deleted,
    merged_into is not null as duplicate,
    array(select json_build_object('updateId',u.record_id,'version',u.update_version) from project_records u
      where u.owner=r.owner and u.project_id=r.project_id and coalesce(u.merged_into,u.series)=r.series
        and u.kind='update' and u.title is not null order by u.sequence) as updates,
    array(select d.record_id from project_records d where d.owner=r.owner and d.project_id=r.project_id
      and d.merged_into=r.series and d.replaces is null and d.title is not null order by d.record_id) as merged
    from project_records r where owner=${owner} and project_id=${projectId} and record_id=${recordId} and kind<>'update'
    for update`.pipe(Effect.flatMap(decodeStates));

  if (
    !before ||
    (!before.deleted &&
      (before.duplicate ||
        (before.kind === "problem" &&
          (!Equal.equals(before.merged, (target.merged ?? []).toSorted()) ||
            !Equal.equals(before.updates, target.updates ?? [])))))
  ) {
    return yield* new Conflict();
  }

  const [updated] = yield* sql`update project_records r set
    title=null,explanation=null,recorded_by=null,reported_origin=null,
    description=null,workaround=null,cost=null
    where owner=${owner} and project_id=${projectId}
      and (record_id=${recordId} and (title is null or kind<>'fixed' or not exists (
          select 1 from project_records newer where newer.owner=r.owner and newer.project_id=r.project_id
            and newer.series=r.series and newer.sequence>r.sequence and ${isReport(sql, "newer")}))
        or coalesce(merged_into,series)=(select series from project_records
          where owner=${owner} and project_id=${projectId} and record_id=${recordId} and kind='problem'))
    returning record_id`;

  if (!updated) {
    return yield* new Conflict();
  }

  if (!before.deleted) {
    yield* recordChange(caller, projectId, deletions[before.kind]);
  }

  return { projectId, recordId };
}, write);
