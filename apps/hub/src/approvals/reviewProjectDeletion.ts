import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { SavedProject } from "@fleetfrog/domain/Project/SavedProject";
import { ApprovalFindings } from "@fleetfrog/protocol/dashboard/approvals";
import { longestStoredTitle, UpdateVersion } from "@fleetfrog/protocol/projects";

import { isoTime } from "../history/sessionHeader.ts";
import { isWhole, openLibrary } from "../library/openLibrary.ts";
import { JsonColumn } from "../persistence/database.ts";
import { problemsIn } from "../projects/projectProblems.ts";
import { showUnseen } from "./untrustedText.ts";

import type { UserId } from "@fleetfrog/protocol/domain/user";

const decodeProjects = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      saved: JsonColumn(SavedProject),
      pending: Schema.Boolean,
      openProblems: Schema.Array(Schema.String),
      closedProblems: Schema.Int,
      items: Schema.Int,
      changes: Schema.Array(Schema.String),
    }),
  ),
);

export const findProject = Effect.fnUntraced(function* (
  owner: UserId,
  projectId: string,
  lock?: "forDecision",
) {
  const sql = yield* SqlClient.SqlClient;

  if (lock) {
    yield* sql`select 1 from projects where owner=${owner} and project_id=${projectId} for update`;
  }

  const [found] = yield* sql`with ${problemsIn(sql, { owner, projectId })}
    select saved,pending is not null as pending,
      array(select title from problems where status='open' order by series) as "openProblems",
      (select count(*)::integer from problems where status<>'open') as "closedProblems",
      (with ${openLibrary(sql, { owner, projects: "all" })}
        select count(*)::integer from items i where i.project=${projectId} and not i.released
          and ${isWhole(sql)}) as items,
      array(select record_id::text ||
        case when kind='update' then ':' || update_version else '' end from project_records
        where owner=${owner} and project_id=${projectId} and title is not null order by sequence) as changes
    from projects where owner=${owner} and project_id=${projectId} and saved is not null`.pipe(
    Effect.flatMap(decodeProjects),
  );

  const saved = found?.saved;

  return {
    title: saved?.name,
    machine: undefined,
    facts: found,
    problem: !found
      ? "This project no longer exists."
      : found.pending
        ? "Another change is in progress. Review the project when it finishes."
        : null,
    describe: (): ApprovalFindings | null =>
      !found
        ? null
        : {
            _tag: "DeleteProject",
            projectId,
            openProblems: found.openProblems.map(showUnseen),
            closedProblems: found.closedProblems,
            links: found.saved.links.map(({ key, title }) =>
              showUnseen(title ? title + " · " + key : key),
            ),
            references: found.saved.references.map(({ label }) => showUnseen(label)),
            items: found.items,
          },
  };
});

const decodeRecords = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      ...ApprovalFindings.cases.DeleteRecord.fields,
      title: Schema.String,
      updates: Schema.Array(Schema.Struct({ ...UpdateVersion.fields, text: Schema.String })),
      merged: Schema.Array(Schema.Struct({ id: Schema.String, title: Schema.String })),
      changes: Schema.Array(Schema.String),
    }),
  ),
);

function deletionTitle(title: string, merged: ReadonlyArray<{ readonly title: string }>) {
  if (merged.length === 0) {
    return title;
  }

  const names: string[] = [];
  let remaining = longestStoredTitle - title.length - " (merged with )".length;

  for (const problem of merged) {
    if (problem.title.length <= remaining) {
      names.push(problem.title);
      remaining -= problem.title.length + 2;
    }
  }

  const more = merged.length - names.length;
  const named = names.length ? `merged with ${names.join(", ")}` : "";

  const count = more
    ? `and ${more} ${named ? "more " : ""}merged problem${more === 1 ? "" : "s"}`
    : "";

  return `${title} (${[named, count].filter(Boolean).join(" ")})`;
}

export const findRecord = Effect.fnUntraced(function* (
  owner: UserId,
  recordId: string,
  lock?: "forDecision",
) {
  const sql = yield* SqlClient.SqlClient;

  if (lock) {
    yield* sql`select 1 from projects where owner=${owner} and project_id=(
      select project_id from project_records where owner=${owner} and record_id=${recordId}) for update`;
  }

  const [found] = yield* sql`with ${problemsIn(sql, { owner })}
    select 'DeleteRecord' as "_tag",r.record_id as "recordId", r.project_id as "projectId",p.saved::json->>'name' as project,
      problem.title,problem.combined as reports,${isoTime(sql, sql`r.recorded_at`)} as "recordedAt",
      array(select json_build_object('updateId',u.record_id,'version',u.update_version,'text',u.title)
        from project_records u where u.owner=r.owner and u.project_id=r.project_id
          and coalesce(u.merged_into,u.series)=r.series and u.kind='update' and u.title is not null order by u.sequence) as updates,
      array(select json_build_object('id',d.problem,'title',d.title) from individual d where d.project_id=r.project_id and d.merged_into=r.series order by d.problem) as merged,
      array(select e.record_id::text from project_records e where e.owner=r.owner and coalesce(e.merged_into,e.series)=r.series
        and e.title is not null order by e.sequence) as changes
    from project_records r join projects p using(owner,project_id)
    join problems problem on problem.problem=r.record_id
    where r.owner=${owner} and r.record_id=${recordId} and r.title is not null and p.pending is null`.pipe(
    Effect.flatMap(decodeRecords),
  );

  return {
    title: found && deletionTitle(found.title, found.merged),
    machine: undefined,
    facts: found,
    problem: found ? null : "This problem is unavailable. Check the project before asking again.",
    describe: (): ApprovalFindings | null =>
      !found
        ? null
        : {
            _tag: "DeleteRecord",
            projectId: found.projectId,
            recordId: found.recordId,
            project: showUnseen(found.project),
            reports: found.reports,
            ...(found.merged.length > 0 && {
              mergedTitles: found.merged.map(({ title }) => showUnseen(title)),
            }),
            ...(found.updates.length > 0 && {
              updateTexts: found.updates.map(({ text }) => showUnseen(text)),
            }),
            recordedAt: found.recordedAt,
          },
  };
});
