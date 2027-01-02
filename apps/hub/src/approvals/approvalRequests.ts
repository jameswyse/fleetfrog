import { randomUUID } from "node:crypto";

import { DateTime, Effect, Option, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { approvalPath } from "@fleetfrog/protocol/dashboard/approvals";
import { InvalidAction } from "@fleetfrog/protocol/dashboard/clientActions";
import { BatchId } from "@fleetfrog/protocol/domain/activity";
import { CleanupSelection } from "@fleetfrog/protocol/domain/containerCleanup";
import { ContainerOutcome } from "@fleetfrog/protocol/domain/containerControl";
import { ApprovalAction } from "@fleetfrog/protocol/domain/hubEvent";
import { CacheReport, type CacheSelection } from "@fleetfrog/protocol/domain/packageCaches";
import { Role } from "@fleetfrog/protocol/domain/user";

import { AuditLog, requesterOf } from "../activity/auditLog.ts";
import { currentOrigin } from "../client/currentOrigin.ts";
import { revisionOf } from "../client/settingActions.ts";
import { JsonColumn } from "../persistence/database.ts";
import { ProjectStore } from "../projects/projectStore.ts";
import { cleanupReport } from "./cleanupReport.ts";

import type { CurrentCaller } from "@fleetfrog/protocol/dashboard/clientRpcs";
import type { RequestedSetting } from "@fleetfrog/protocol/dashboard/settingApproval";
import type { T3SyncReview } from "@fleetfrog/protocol/dashboard/t3ProjectUpdate";
import type { ServiceSelection } from "@fleetfrog/protocol/domain/serviceUpdate";
import type { UserId } from "@fleetfrog/protocol/domain/user";
import type { AskToPublish } from "@fleetfrog/protocol/skills/skillSet";

export type Grant = Extract<CurrentCaller["Service"], { _tag: "Grant" }>;

export const unconfirmedSync = "FleetFrog couldn't confirm the changes.";

export const canSeeApproval = (role: Role, action: ApprovalAction) =>
  role === "admin" ||
  (action !== "CleanPackageCache" &&
    action !== "CleanContainers" &&
    action !== "UpdateService" &&
    action !== "SyncToT3Code");

const answerWithin = "24 hours";
const keptAfterwards = "7 days";
const waitingPerClient = 5;
const waitingPerPerson = 20;

const Names = JsonColumn(Schema.Array(Schema.String));
const encodeNames = Schema.encodeSync(Names);

const RequestRow = Schema.Struct({
  id: Schema.String,
  client: Schema.String,
  action: ApprovalAction,
  name: Schema.String,
  machine: Schema.NullOr(Schema.String),
  input_json: Schema.fromJsonString(Schema.Unknown),
  target: Schema.String,
  agent_result: Schema.NullOr(Schema.String),
  cache_result: Schema.NullOr(Schema.fromJsonString(CacheReport)),
  cleanup_result: Schema.NullOr(Schema.fromJsonString(ContainerOutcome)),
  reason: Schema.NullOr(Schema.String),
  seen_json: Schema.NullOr(Names),
  requested_at: Schema.DateTimeUtcFromDate,
  expires_at: Schema.DateTimeUtcFromDate,
  expired: Schema.Boolean,
  deletion: Schema.NullOr(Schema.Literals(["Running", "Failed"])),
  decision: Schema.NullOr(Schema.Literals(["Approved", "Declined"])),
  decided_at: Schema.NullOr(Schema.DateTimeUtcFromDate),
  batch_id: Schema.NullOr(BatchId),
  approved_revision: Schema.NullOr(Schema.String),
  label: Schema.NullOr(Schema.String),
  role: Role,
  permitted: Schema.Boolean,
});
export type RequestRow = typeof RequestRow.Type;

const decodeRequests = Schema.decodeUnknownEffect(Schema.Array(RequestRow));

const decodeWaiting = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      id: Schema.String,
      expires_at: Schema.DateTimeUtcFromDate,
      same: Schema.Boolean,
    }),
  ),
);

const decodeCounts = Schema.decodeUnknownEffect(
  Schema.Tuple([Schema.Struct({ mine: Schema.Int, everyone: Schema.Int })]),
);

const decodeStates = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      id: Schema.String,
      action: ApprovalAction,
      name: Schema.String,
      machine: Schema.NullOr(Schema.String),
      selection: Schema.NullOr(Schema.fromJsonString(CleanupSelection)),
      cache_result: RequestRow.fields.cache_result,
      agent_result: Schema.NullOr(Schema.String),
      cleanup_result: RequestRow.fields.cleanup_result,
      state: Schema.Literals([
        "Waiting",
        "Running",
        "Done",
        "BackupRequested",
        "Failed",
        "Declined",
        "Expired",
      ]),
      requested_at: Schema.DateTimeUtcFromDate,
      expires_at: Schema.DateTimeUtcFromDate,
      batch_id: Schema.NullOr(BatchId),
    }),
  ),
);

export const lockRequests = Effect.fnUntraced(function* (owner: UserId) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`select pg_advisory_xact_lock(hashtextextended(${`approvals ${owner}`},0))`;
});

export const subjectOf = ({ name, machine }: Pick<RequestRow, "name" | "machine">) =>
  machine === null ? name : `${name} on ${machine}`;

export const forgetOldRequests = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`delete from approval_requests
    where coalesce(decided_at,expires_at) < now() - ${keptAfterwards}::interval`;
});

const deletions: Partial<Record<ApprovalAction, string>> = {
  ClearRebuildable: "everything in the listed build folders",
  DeleteProject: "the project, including its problems and links",
  DeleteRecord: "the problem, including all its reports and updates",
  DeleteSession: "the session, its copies and their subagents from the hub",
  DeleteLibraryVersion: "the selected Library version and its files",
  DeleteLibraryComment: "the comment on this Library item",
  DeleteLibraryItem: "the Library item and every version of it",
};

export const askForApproval = Effect.fn("Approvals.ask")(function* (
  caller: Grant,
  request: {
    readonly action: ApprovalAction;
    readonly target: string;
    readonly name: string;
    readonly machine?: string;
    readonly input:
      | ((CleanupSelection | ServiceSelection | CacheSelection) & { readonly reason?: never })
      | { readonly reason?: string }
      | { readonly change: RequestedSetting; readonly reason?: never }
      | { readonly item: string; readonly comment: string; readonly reason?: never }
      | { readonly session: string; readonly reason?: never }
      | (AskToPublish & { readonly reason?: never })
      | (T3SyncReview & { readonly reason?: string });
    readonly revision: string;
    readonly seen: ReadonlyArray<string>;
  },
) {
  const sql = yield* SqlClient.SqlClient;
  const { action, target, name, seen } = request;
  const machine = request.machine ?? null;
  const { reason, ...input } = request.input;
  const { owner, id: client } = caller;
  const origin = yield* currentOrigin;
  yield* lockRequests(owner);

  const inputJson = JSON.stringify(input);
  const seenJson = encodeNames(seen);
  const asked = revisionOf("asked", [request.input, name, machine, request.revision]);

  const [waiting] = yield* sql`select id,expires_at,asked_revision=${asked} as same
    from approval_requests where owner=${owner} and client=${client} and action=${action}
      and target=${target} and decision is null and expires_at>now()`.pipe(
    Effect.flatMap(decodeWaiting),
  );

  const deletion = deletions[action];

  const receipt = (id: string, expiresAt: DateTime.Utc) => ({
    applied: "ApprovalRequested" as const,
    result: {
      requestId: id,
      state: "Waiting" as const,
      link: origin + approvalPath(id),
      expiresAt: DateTime.formatIso(expiresAt),
    },
    help:
      "Nothing has changed yet. " +
      (action === "ChangeSettings"
        ? `Tell your person: "Open this link to review and approve the request: ${name}." Never ask for or send credentials in chat.`
        : deletion
          ? `Give your person the link and say "Open this link to review whether to permanently delete ${deletion}."`
          : "Give your person the link, so they can review this and decide.") +
      " Then give the request ID as target in the requests area to check what they decided.",
  });

  if (waiting?.same) {
    return receipt(waiting.id, waiting.expires_at);
  }

  if (!waiting) {
    const [{ mine, everyone }] =
      yield* sql`select count(*) filter (where client=${client})::integer as mine,
        count(*)::integer as everyone
      from approval_requests where owner=${owner} and decision is null and expires_at>now()`.pipe(
        Effect.flatMap(decodeCounts),
      );

    if (mine >= waitingPerClient || everyone >= waitingPerPerson) {
      return yield* new InvalidAction({
        unavailable: true,
        reason:
          "Too many requests are waiting for your person. Ask them to decide on those first. The requests area lists yours.",
      });
    }
  }

  const id = waiting?.id ?? randomUUID();

  const [saved] = yield* sql`insert into approval_requests
      (id,owner,client,action,target,name,machine,input_json,reason,seen_json,asked_revision,expires_at)
    values (${id},${owner},${client},${action},${target},${name},${machine},${inputJson},${reason ?? null},
      ${seenJson},${asked},now()+${answerWithin}::interval)
    on conflict (id) do update set name=excluded.name,machine=excluded.machine,
      input_json=excluded.input_json,reason=excluded.reason,seen_json=excluded.seen_json,
      asked_revision=excluded.asked_revision,
      requested_at=excluded.requested_at,expires_at=excluded.expires_at
    returning id,expires_at,false as same`.pipe(Effect.flatMap(decodeWaiting));

  if (!saved) {
    return yield* Effect.die("The approval request wasn't saved.");
  }

  yield* AuditLog.use((audit) =>
    audit.recordForOwner({
      owner,
      by: requesterOf(caller),
      event: { _tag: "ActionRequested", action },
      detail: { name: subjectOf({ name, machine }) },
    }),
  );

  return receipt(id, saved.expires_at);
});

const deletion = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const projects = yield* Effect.serviceOption(ProjectStore);

  const removing = Option.isSome(projects)
    ? [...projects.value.removing.values()].filter((id) => id !== null)
    : [];

  return sql`case when r.action='UpdateService' then
    case when r.cleanup_result is null and r.decided_at>now()-interval '12 minutes' then 'Running'
      when r.cleanup_result is null or r.cleanup_result::json->>'problem' is not null then 'Failed' end
    when r.action='CleanPackageCache' then
    case when r.cache_result is null and r.decided_at>now()-interval '62 minutes' then 'Running'
      when r.cache_result::json->'result'->>'_tag' is distinct from 'Cleaned' then 'Failed' end
    when r.action='CleanContainers' then
    case when r.cleanup_result is null and r.decided_at>now()-interval '2 minutes' then 'Running'
      when r.cleanup_result is null or r.cleanup_result::json->>'problem' is not null then 'Failed' end
    when r.action='SyncToT3Code' then
    case when r.agent_result is null and r.decided_at>now()-interval '20 minutes' then 'Running'
      when r.agent_result is distinct from '' then 'Failed' end
    when r.action='ChangeSettings' and r.target like 'ChangeAgent/%' then
    case when r.agent_result is null and r.decided_at>now()-interval '1 minute' then 'Running'
      when r.agent_result is distinct from '' then 'Failed' end
    when r.action='DeleteProject' then
    (select case when p.pending::jsonb->>'_tag'='Delete' then 'Running' else 'Failed' end from projects p
      where p.owner=r.owner and p.project_id=r.target)
    when r.action='ChangeSettings' and r.target like 'DeleteUser/%' then
    case when r.user_deleted then null when r.id=any(${removing}::text[]) then 'Running' else 'Failed' end
    end`;
});

export const listRequests = Effect.fn("Approvals.list")(function* (
  { owner, id: client, role }: Grant,
  canReadCleanup: boolean,
  canUpdateService: boolean,
  canCleanCaches: boolean,
  target?: string,
) {
  const sql = yield* SqlClient.SqlClient;
  const origin = yield* currentOrigin;

  const found =
    yield* sql`select r.id,r.action,r.name,r.machine,r.requested_at,r.expires_at,r.batch_id,
      case when r.action='CleanContainers' and r.decision='Approved' then r.input_json end as selection,
      r.cleanup_result,r.cache_result,r.agent_result,
      case when r.decision='Declined' then 'Declined'
        when r.decision is null then case when r.expires_at>now() then 'Waiting' else 'Expired' end
        when r.action in ('DeleteProject','CleanContainers','UpdateService','CleanPackageCache','SyncToT3Code') or (r.action='ChangeSettings' and (r.target like 'DeleteUser/%' or r.target like 'ChangeAgent/%')) then coalesce(${yield* deletion},'Done')
        when r.action='ChangeSettings' and r.input_json::json->'change'->>'_tag' in ('BackUpNow','BackUpToFolder') then 'BackupRequested'
        when runs.unfinished then 'Running'
        when runs.succeeded or r.batch_id is null then 'Done'
        else 'Failed' end as state
    from approval_requests r left join lateral (
      select bool_or(status in ('Queued','Running')) as unfinished,
        bool_and(status='Succeeded') as succeeded
      from action_runs where batch_id=r.batch_id
    ) runs on true
    where r.owner=${owner} and r.client=${client} and (${canCleanCaches} or r.action<>'CleanPackageCache') and (${canReadCleanup} or r.action<>'CleanContainers') and (${canUpdateService} or r.action<>'UpdateService') and (${canSeeApproval(role, "SyncToT3Code")} or r.action<>'SyncToT3Code') ${target === undefined ? sql`` : sql`and r.id=${target}`}
    order by r.requested_at desc,r.id`.pipe(Effect.flatMap(decodeStates));

  if (target !== undefined && !found.length) {
    return yield* new InvalidAction({ reason: "Choose a request ID from the requests area." });
  }

  return {
    current: found.map((request) => {
      const cleanup =
        request.selection && request.state !== "Running"
          ? cleanupReport(request.selection, request.cleanup_result)
          : null;

      return {
        requestId: request.id,
        action: request.action,
        name: request.name,
        ...(request.machine !== null && { machine: request.machine }),
        state:
          cleanup?.unknown.length ||
          (request.action === "CleanPackageCache" &&
            request.state === "Failed" &&
            (!request.cache_result || request.cache_result.result._tag === "Unknown"))
            ? "Unknown"
            : cleanup?.deleted.length && cleanup.problem !== null
              ? "Partial"
              : request.state,
        ...(cleanup && { cleanup }),
        ...(request.cache_result && { cache: request.cache_result }),
        ...(request.action === "SyncToT3Code" &&
          request.state === "Failed" && {
            problem: request.agent_result ?? unconfirmedSync,
          }),
        ...(request.state === "Waiting" && { link: origin + approvalPath(request.id) }),
        requestedAt: DateTime.formatIso(request.requested_at),
        expiresAt: DateTime.formatIso(request.expires_at),
        ...(request.batch_id !== null && { batchId: request.batch_id }),
      };
    }),
    help: "Your requests for approval from the last 7 days. BackupRequested means the run was requested. Check the backups area for a new successful upload before relying on it. If one has a batchId, give it as target in the batch area for details. Ask again only if your person still wants it.",
  };
});

export const findRequest = Effect.fnUntraced(function* (
  owner: UserId,
  id: string,
  lock?: "forDecision",
) {
  const sql = yield* SqlClient.SqlClient;

  const [found] =
    yield* sql`select r.id,r.client,r.action,r.name,r.machine,r.input_json,r.target,r.agent_result,r.cleanup_result,r.cache_result,r.reason,
      r.seen_json,r.requested_at,r.expires_at,r.expires_at<=clock_timestamp() as expired,r.decision,
      r.decided_at,r.batch_id,r.approved_revision,case when r.decision='Approved' then ${yield* deletion} end as deletion,g.label,u.role,g.project_ids is null and case r.action
        when 'DeleteSession' then g.access='edit' and g.history_read
        when 'DeleteProject' then g.access='edit'
        when 'DeleteRecord' then g.access='edit'
        when 'DeleteLibraryVersion' then g.access='edit'
        when 'DeleteLibraryComment' then g.access='edit'
        when 'DeleteLibraryItem' then g.access='edit'
        when 'PublishSkills' then g.skills_edit
        when 'UpdateService' then g.containers_read and g.container_control and u.role='admin'
        when 'CleanPackageCache' then g.fleet_actions and u.role='admin'
        when 'CleanContainers' then g.containers_read and g.container_cleanup and u.role='admin'
        when 'EmptyTrashAutomatically' then g.settings_write
        when 'ChangeSettings' then case
          when r.input_json::json->'change'->>'_tag'='MoveSession' then g.access='edit' and g.history_read
          when r.input_json::json->'change'->>'_tag' in ('DismissProblem','ReopenProblem','DeleteProjectGroup') then g.access='edit'
          else g.settings_write end
        else g.fleet_actions end as permitted
    from approval_requests r join project_grants g on g.owner=r.owner and g.id=r.client
    join users u on u.id=r.owner
    where r.id=${id} and r.owner=${owner} ${lock ? sql`for update of r for share of g,u` : sql``}`.pipe(
      Effect.flatMap(decodeRequests),
    );

  return found;
});

export const saveDecision = Effect.fnUntraced(function* (
  owner: UserId,
  { id, action, label, name, machine }: RequestRow,
  decision: "Approved" | "Declined",
  approved: { readonly batchId: BatchId | null; readonly revision: string } | null,
) {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`update approval_requests set decision=${decision},decided_at=now(),
    batch_id=${approved?.batchId ?? null},approved_revision=${approved?.revision ?? null},
    name=${name},machine=${machine},reason=null,seen_json=null where id=${id}`;

  yield* AuditLog.use((audit) =>
    audit.recordForOwner({
      owner,
      by: { grant: null },
      event: { _tag: decision === "Approved" ? "ActionApproved" : "ActionDeclined", action },
      detail: { name: subjectOf({ name, machine }), ...(label !== null && { askedBy: label }) },
    }),
  );
});
