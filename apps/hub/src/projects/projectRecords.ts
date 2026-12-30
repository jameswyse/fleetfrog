import { Effect, Equal, Schema, Struct } from "effect";
import { SqlClient } from "effect/sql";

import { Conflict, CurrentCaller, Denied } from "@fleetfrog/protocol/dashboard/clientRpcs";
import { MessagePlace } from "@fleetfrog/protocol/domain/history";
import { LibraryVersion, LibraryVersionMissing } from "@fleetfrog/protocol/library/libraryItem";
import {
  ProjectRecord,
  UpdateVersion,
  RecordReceipt,
  type DashboardRecordInput,
  type RecordInput,
  type RecordTarget,
} from "@fleetfrog/protocol/projects";

import { requireOwner } from "../client/clientAuthenticationLive.ts";
import { openSession } from "../history/openSession.ts";
import { reportedOrigin } from "../history/reportedOrigin.ts";
import { isoTime } from "../history/sessionHeader.ts";
import { libraryReader, openItems } from "../library/libraryAccess.ts";
import { transaction } from "../persistence/transaction.ts";
import { isReport } from "./projectProblems.ts";
import { ProjectStore } from "./projectStore.ts";
import { projectAccess, recordChange, write } from "./recordAccess.ts";
import { recordSource } from "./recordSource.ts";

import type { Statement } from "effect/sql";

import type { ProjectSelection } from "@fleetfrog/protocol/dashboard/clientGrants";

type Target = typeof RecordTarget.Type;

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

  const { source, reported } = yield* recordSource(caller);

  return yield* sql`with records as (
    select *,lag(record_id) over(partition by series order by sequence desc) as successor
    from project_records where owner=${caller.owner} and project_id=${projectId} and title is not null
      and kind in ('decision','result')
  )
  select project_id as "projectId", record_id as "recordId", kind,title,explanation,
    recorded_by as "recordedBy",${isoTime(sql, sql`recorded_at`)} as "recordedAt",
    ${isoTime(sql, sql`confirmed_at`)} as "confirmedAt", successor as "replacedBy", ${source} as source,${reported("r")} as "reportedOrigin",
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

export const recordsAbout = (
  sql: SqlClient.SqlClient,
  kind: RecordInput["kind"],
  projects: ProjectSelection,
  about: Statement.Fragment,
  { earlier = false }: { readonly earlier?: boolean } = {},
) => sql`
  select r.record_id as record,r.project_id as project,r.title,r.explanation,
    r.confirmed_at is not null as confirmed,r.sequence,s.number as version,s.save_id
  from project_records r join library_versions s
    on s.item_id=r.library_item and s.number=r.library_version
  where ${about} and r.kind=${kind} and r.title is not null
    ${earlier ? sql`` : sql`and ${current(sql)}`} ${projects === "all" ? sql`` : sql`and r.project_id=any(${projects}::text[])`}`;

const requireVersion = Effect.fnUntraced(function* (
  { owner }: CurrentCaller["Service"],
  { item, version }: LibraryVersion,
) {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`select 1 from library_versions v join library_items i on i.id=v.item_id
    where i.owner=${owner} and i.id=${item} and i.trashed_at is null
      and v.number=${version} and v.trashed_at is null for share of v`.pipe(
    Effect.filterOrFail(
      ({ length }) => length > 0,
      () => new LibraryVersionMissing(),
    ),
  );
});

const trashedVersion = Effect.fnUntraced(function* ({ projectId, recordId }: Target) {
  const { owner } = yield* CurrentCaller;
  const sql = yield* SqlClient.SqlClient;

  const [linked] = yield* sql`select v.item_id as item,v.number as version
    from project_records r
    join library_versions v on v.item_id=r.library_item and v.number=r.library_version
    join library_items i on i.id=v.item_id
    where r.owner=${owner} and r.project_id=${projectId} and r.record_id=${recordId}
      and (v.trashed_at is not null or i.trashed_at is not null)`.pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(Schema.Array(LibraryVersion))),
  );

  return linked;
});

const requireMessage = Effect.fnUntraced(function* (
  caller: CurrentCaller["Service"],
  { session, ordinal }: MessagePlace,
) {
  const reader = { owner: caller.owner, projects: yield* caller.history };

  return yield* openSession(reader, session).pipe(
    Effect.filterOrFail(
      ({ events }) => ordinal < events,
      () => new Denied(),
    ),
  );
});

const messageOf = Effect.fnUntraced(function* ({ projectId, recordId }: Target) {
  const { owner } = yield* CurrentCaller;
  const sql = yield* SqlClient.SqlClient;

  const [message] = yield* sql`select source_session as session,source_ordinal as ordinal,
      source_numbering as numbering from project_records
    where owner=${owner} and project_id=${projectId} and record_id=${recordId}
      and source_session is not null`.pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(Schema.Array(MessagePlace))),
  );

  return message;
});

const sameVersion = Schema.toEquivalence(LibraryVersion);

export const addRecord = Effect.fn("Records.add")(function* (input: DashboardRecordInput) {
  const { projectId, commandId, kind, title, explanation = null, replaces = null } = input;
  const caller = yield* projectAccess(projectId, "write");
  const { owner } = caller;
  const grant = caller._tag === "Grant" ? caller.id : null;
  const sql = yield* SqlClient.SqlClient;

  const trashed =
    caller._tag === "Owner" && replaces !== null
      ? yield* trashedVersion({ projectId, recordId: replaces })
      : undefined;

  const library = input.library ?? trashed;
  const { item = null, version = null } = library ?? {};

  const kept =
    caller._tag === "Owner" && replaces !== null
      ? yield* messageOf({ projectId, recordId: replaces })
      : undefined;

  if (input.message && kind !== "decision") {
    yield* requireOwner;
  }

  const { session = null, ordinal = null, numbering = null } = input.message ?? kept ?? {};

  const [existing] = yield* sql`select record_id as "recordId",
    kind=${kind} and title=${title} and explanation is not distinct from ${explanation}
    and recorded_by is not distinct from ${grant} and replaces is not distinct from ${replaces}
    and library_item is not distinct from ${item}
    and library_version is not distinct from ${version}
    and source_session is not distinct from ${session}
    and source_ordinal is not distinct from ${ordinal}
    and source_numbering is not distinct from ${numbering} as matches
    from project_records where owner=${owner} and project_id=${projectId} and command_id=${commandId}`;

  if (existing && !existing.matches) {
    return yield* new Conflict();
  }

  if (!existing && library && !(trashed && sameVersion(library, trashed))) {
    yield* requireVersion(caller, library);
  }

  if (!existing && input.message) {
    const header = yield* requireMessage(caller, input.message);

    if (caller._tag === "Grant" && input.message.numbering !== header.numbering) {
      return yield* new Conflict();
    }
  }

  const [saved] = existing
    ? [existing]
    : yield* sql`insert into project_records
    (owner,project_id,command_id,recorded_by,reported_origin,kind,title,explanation,replaces,library_item,library_version,
      source_session,source_ordinal,source_numbering,confirmed_at,series)
    select ${owner},${projectId},${commandId},${grant},${reportedOrigin(caller)},${kind},${title},${explanation},${replaces},${item}::uuid,${version}::integer,
    ${session}::uuid,${ordinal}::integer,${numbering}::integer,
    ${caller._tag === "Owner" && kind === "result" ? sql`clock_timestamp()` : sql`null`},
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

const deletions = {
  decision: "RecordDeleted",
  result: "RecordDeleted",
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
      confirmed: Schema.Boolean,
    }),
  ),
);

export const manageRecord = Effect.fn("Records.manage")(function* (
  action: "confirm" | "delete",
  target: Target & {
    readonly merged?: ReadonlyArray<string>;
    readonly updates?: ReadonlyArray<UpdateVersion>;
  },
) {
  const caller = yield* requireOwner;
  const { owner } = caller;
  const { projectId, recordId } = target;
  yield* projectAccess(projectId, "write");
  const sql = yield* SqlClient.SqlClient;

  const [before] =
    yield* sql`select kind,title is null as deleted,confirmed_at is not null as confirmed,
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
    ${
      action === "confirm"
        ? sql`confirmed_at=coalesce(confirmed_at,clock_timestamp())`
        : sql`title=null,explanation=null,recorded_by=null,reported_origin=null,confirmed_at=null,library_item=null,library_version=null,
          source_session=null,source_ordinal=null,source_numbering=null,
          description=null,workaround=null,cost=null`
    }
    where owner=${owner} and project_id=${projectId}
    ${
      action === "confirm"
        ? sql`and record_id=${recordId} and title is not null and kind='result' and ${current(sql)}`
        : sql`and (record_id=${recordId} and (title is null or kind<>'fixed' or not exists (
              select 1 from project_records newer where newer.owner=r.owner and newer.project_id=r.project_id
                and newer.series=r.series and newer.sequence>r.sequence and ${isReport(sql, "newer")}))
            or coalesce(merged_into,series)=(select series from project_records
            where owner=${owner} and project_id=${projectId} and record_id=${recordId} and kind='problem'))`
    }
    returning record_id`;

  if (!updated) {
    return yield* new Conflict();
  }

  if (!(action === "confirm" ? before.confirmed : before.deleted)) {
    yield* recordChange(
      caller,
      projectId,
      action === "confirm" ? "RecordConfirmed" : deletions[before.kind],
    );
  }

  return { projectId, recordId };
}, write);
