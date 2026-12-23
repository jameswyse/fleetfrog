import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { SavedProject } from "@fleetfrog/domain/Project/SavedProject";
import {
  Conflict,
  CurrentCaller,
  Denied,
  ProjectsUnavailable,
} from "@fleetfrog/protocol/dashboard/clientRpcs";
import {
  LibraryVersionMissing,
  type LibraryVersion,
} from "@fleetfrog/protocol/library/libraryItem";
import {
  ProjectRecord,
  RecordReceipt,
  type RecordInput,
  type RecordTarget,
} from "@fleetfrog/protocol/projects";

import { AuditLog, requesterOf } from "../activity/auditLog.ts";
import { requireOwner } from "../client/clientAuthenticationLive.ts";
import { receiptSource } from "../history/receiptSources.ts";
import { isoTime } from "../history/sessionHeader.ts";
import { libraryReader, openItems } from "../library/libraryAccess.ts";
import { JsonColumn } from "../persistence/database.ts";
import { rpcStorage } from "../persistence/storageFailure.ts";
import { ProjectStore } from "./projectStore.ts";

import type { Statement } from "effect/sql";

import type { ProjectSelection } from "@fleetfrog/protocol/dashboard/clientGrants";
import type { ProjectChange } from "@fleetfrog/protocol/domain/hubEvent";

type Target = typeof RecordTarget.Type;

const projectAccess = Effect.fnUntraced(function* (projectId: string, intent: "read" | "write") {
  const caller = yield* CurrentCaller;
  const { owner } = caller;
  const sql = yield* SqlClient.SqlClient;
  const store = yield* ProjectStore;

  if (intent === "write") {
    if (caller._tag === "Owner") {
      yield* caller.write;
    } else if (caller.access !== "edit") {
      return yield* new Denied();
    }
  }

  const projects = yield* caller.projects;

  if (projects !== "all" && !projects.includes(projectId)) {
    return yield* new Denied();
  }

  const [row] = yield* sql`select pending is not null as blocked from projects
    where owner=${owner} and project_id=${projectId} and saved is not null
    ${intent === "write" ? sql`for update` : sql`for share`}`;

  if (!row) {
    return yield* new Denied();
  }

  if ((intent === "write" && row.blocked) || store.removing.has(owner)) {
    return yield* new ProjectsUnavailable();
  }

  return caller;
});

function transaction<A, E, R>(effect: Effect.Effect<A, E, R>) {
  return SqlClient.SqlClient.use((sql) => sql.withTransaction(effect)).pipe(
    Effect.withTracerEnabled(false),
    rpcStorage,
  );
}

function write<A, E, R>(effect: Effect.Effect<A, E, R>) {
  return ProjectStore.use((store) => store.available).pipe(Effect.andThen(transaction(effect)));
}

export const readRecords = Effect.fn("Records.read")(function* ({
  projectId,
  earlier,
}: {
  projectId: string;
  earlier?: boolean;
}) {
  yield* ProjectStore.use((store) => store.requireReady);
  const caller = yield* projectAccess(projectId, "read");
  const reader = yield* libraryReader;
  const sql = yield* SqlClient.SqlClient;

  const source = yield* receiptSource(caller, {
    owner: sql`r.owner`,
    key: sql`r.project_id||':'||r.command_id||':'||r.record_id`,
    at: sql`r.recorded_at`,
  });

  return yield* sql`with records as (
    select *,lag(record_id) over(partition by series order by sequence desc) as successor
    from project_records where owner=${caller.owner} and project_id=${projectId} and title is not null
  )
  select project_id as "projectId", record_id as "recordId", kind,title,explanation,
    recorded_by as "recordedBy",${isoTime(sql, sql`recorded_at`)} as "recordedAt",
    ${isoTime(sql, sql`confirmed_at`)} as "confirmedAt", successor as "replacedBy", ${source} as source,
    (select json_build_object('item',i.id,'version',v.number,'title',i.title)
      from library_versions v join library_items i on i.id=v.item_id
      where i.id=r.library_item and v.number=r.library_version and v.trashed_at is null and i.trashed_at is null
        and ${openItems(sql, reader)}) as library
  from records r ${earlier ? sql`` : sql`where successor is null`} order by sequence desc`.pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(Schema.Array(ProjectRecord))),
  );
}, transaction);

const current = (sql: SqlClient.SqlClient) => sql`not exists (
  select 1 from project_records newer where newer.owner=r.owner and newer.project_id=r.project_id
    and newer.series=r.series and newer.sequence>r.sequence and newer.title is not null)`;

export const resultsFor = (
  sql: SqlClient.SqlClient,
  projects: ProjectSelection,
  about: Statement.Fragment,
) => sql`
  select r.record_id as record,r.title,r.confirmed_at is not null as confirmed,r.sequence,s.number as version,s.save_id
  from project_records r join library_versions s
    on s.item_id=r.library_item and s.number=r.library_version
  where ${about} and r.kind='result' and r.title is not null
    and ${current(sql)} ${projects === "all" ? sql`` : sql`and r.project_id=any(${projects}::text[])`}`;

const requireVersion = Effect.fnUntraced(function* (
  { owner }: CurrentCaller["Service"],
  { item, version }: LibraryVersion,
) {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`select 1 from library_versions v join library_items i on i.id=v.item_id
    where i.owner=${owner} and i.id=${item} and i.trashed_at is null
      and v.number=${version} and v.trashed_at is null`.pipe(
    Effect.filterOrFail(
      ({ length }) => length > 0,
      () => new LibraryVersionMissing(),
    ),
  );
});

const decodeNames = Schema.decodeUnknownEffect(
  Schema.Tuple([
    Schema.Struct({ saved: JsonColumn(Schema.Struct({ name: SavedProject.fields.name })) }),
  ]),
);

const recordChange = Effect.fnUntraced(function* (
  caller: CurrentCaller["Service"],
  projectId: string,
  change: ProjectChange,
) {
  const { owner } = caller;
  const sql = yield* SqlClient.SqlClient;
  const audit = yield* AuditLog;

  const [{ saved }] = yield* sql`select saved from projects
    where owner=${owner} and project_id=${projectId}`.pipe(Effect.flatMap(decodeNames));

  yield* audit.recordForOwner({
    owner,
    by: requesterOf(caller),
    event: { _tag: "ProjectChanged" },
    detail: { name: saved.name, change },
  });
});

export const addRecord = Effect.fn("Records.add")(function* (input: RecordInput) {
  const { projectId, commandId, kind, title, explanation = null, replaces = null } = input;
  const caller = yield* projectAccess(projectId, "write");
  const { owner } = caller;
  const grant = caller._tag === "Grant" ? caller.id : null;
  const { item = null, version = null } = input.library ?? {};
  const sql = yield* SqlClient.SqlClient;

  const [existing] = yield* sql`select record_id as "recordId",
    kind=${kind} and title=${title} and explanation is not distinct from ${explanation}
    and recorded_by is not distinct from ${grant} and replaces is not distinct from ${replaces}
    and library_item is not distinct from ${item}
    and library_version is not distinct from ${version} as matches
    from project_records where owner=${owner} and project_id=${projectId} and command_id=${commandId}`;

  if (existing && !existing.matches) {
    return yield* new Conflict();
  }

  if (!existing && input.library) {
    yield* requireVersion(caller, input.library);
  }

  const [saved] = existing
    ? [existing]
    : yield* sql`insert into project_records
    (owner,project_id,command_id,recorded_by,kind,title,explanation,replaces,library_item,library_version,series)
    select ${owner},${projectId},${commandId},${grant},${kind},${title},${explanation},${replaces},${item}::uuid,${version}::integer,
    ${
      replaces
        ? sql`series from project_records r where owner=${owner} and project_id=${projectId}
      and kind=${kind} and record_id=${replaces} and title is not null and ${current(sql)}`
        : sql`gen_random_uuid()`
    }
    returning record_id as "recordId"`;

  if (!saved) {
    return yield* new Conflict();
  }

  if (!existing) {
    yield* recordChange(caller, projectId, "RecordAdded");
  }

  return yield* Schema.decodeUnknownEffect(RecordReceipt)({
    projectId,
    commandId,
    recordId: saved.recordId,
    status: existing ? "Unchanged" : "Recorded",
  });
}, write);

const decodeStates = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ deleted: Schema.Boolean, confirmed: Schema.Boolean })),
);

export const manageRecord = Effect.fn("Records.manage")(function* (
  action: "confirm" | "delete",
  target: Target,
) {
  const caller = yield* requireOwner;
  const { owner } = caller;
  const { projectId, recordId } = target;
  yield* projectAccess(projectId, "write");
  const sql = yield* SqlClient.SqlClient;

  const [before] = yield* sql`select title is null as deleted,confirmed_at is not null as confirmed
    from project_records where owner=${owner} and project_id=${projectId} and record_id=${recordId}
    for update`.pipe(Effect.flatMap(decodeStates));

  const [updated] = yield* sql`update project_records r set
    ${
      action === "confirm"
        ? sql`confirmed_at=coalesce(confirmed_at,clock_timestamp())`
        : sql`title=null,explanation=null,recorded_by=null,confirmed_at=null,library_item=null,library_version=null`
    }
    where owner=${owner} and project_id=${projectId} and record_id=${recordId}
    ${action === "confirm" ? sql`and title is not null and kind='result' and ${current(sql)}` : sql``}
    returning record_id`;

  if (!updated) {
    return yield* new Conflict();
  }

  if (action === "confirm" ? !before?.confirmed : !before?.deleted) {
    yield* recordChange(
      caller,
      projectId,
      action === "confirm" ? "RecordConfirmed" : "RecordDeleted",
    );
  }

  return target;
}, write);
