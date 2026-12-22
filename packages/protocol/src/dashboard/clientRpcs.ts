import { Context, Schema, Struct } from "effect";
import { Rpc, RpcGroup, RpcMiddleware } from "effect/rpc";

import { Count } from "../domain/count.ts";
import {
  ConversationPage,
  EventBody,
  HistoryRead,
  SearchResults,
  SessionCounts,
  SessionList,
  SessionOutline,
  SessionPage,
  validSessionWindow,
} from "../domain/history.ts";
import { AccountLimits } from "../domain/limits.ts";
import { RequestTrace } from "../domain/requestTrace.ts";
import { StorageUnavailable } from "../domain/storageUnavailable.ts";
import { UsageRead, UsageReport } from "../domain/usage.ts";
import { ProjectCommand, ProjectReceipt } from "../projects/projectCommand.ts";
import { ProjectSnapshot } from "../projects/projectSnapshot.ts";
import { ClientGrant, GrantChange, GrantReceipt, IssuedGrant } from "./clientGrants.ts";
import {
  MachineCollection,
  ManageHistory,
  MoveReceipt,
  PermitReceipt,
  PurgeReceipt,
  RepositorySessions,
} from "./history.ts";
import { DirectoryChange, DirectoryReceipt, ProjectDirectory } from "./projectDirectory.ts";

import type { Effect } from "effect";

import type { UserId } from "../domain/user.ts";
import type { ProjectSelection } from "./clientGrants.ts";

export class Denied extends Schema.TaggedError<Denied, { readonly brand: unique symbol }>()(
  "Denied",
  {},
) {}
export class Conflict extends Schema.TaggedError<Conflict, { readonly brand: unique symbol }>()(
  "Conflict",
  {},
) {}
export class InvalidSelection extends Schema.TaggedError<
  InvalidSelection,
  { readonly brand: unique symbol }
>()("InvalidSelection", {}) {}
export class ProjectsUnavailable extends Schema.TaggedError<
  ProjectsUnavailable,
  { readonly brand: unique symbol }
>()("ProjectsUnavailable", {}) {}
export class SearchTimeout extends Schema.TaggedError<
  SearchTimeout,
  { readonly brand: unique symbol }
>()("SearchTimeout", {}) {}

export const EditRejection = Schema.TaggedUnion({
  CommandIdReused: {},
  ProjectNotVisible: { projectId: Schema.String },
  ProjectMissing: { projectId: Schema.String },
  RevisionConflict: { expected: Schema.Int, actual: Schema.Int },
  DuplicateLink: { linkId: Schema.String },
  LinkMissing: { linkId: Schema.String },
});
export type EditRejection = typeof EditRejection.Type;
const EditError = Schema.Union([EditRejection, ProjectsUnavailable]);

type Check<A> = Effect.Effect<A, Denied | StorageUnavailable>;
export class CurrentCaller extends Context.Service<
  CurrentCaller,
  {
    readonly owner: UserId;
    readonly projects: Check<ProjectSelection>;
    readonly history: Check<ProjectSelection>;
  } & (
    | { readonly _tag: "Owner"; readonly write: Check<void> }
    | { readonly _tag: "Grant"; readonly access: "read" | "edit" }
  )
>()("fleetfrog/CurrentCaller") {}
export class ClientAuthentication extends RpcMiddleware.Service<
  ClientAuthentication,
  { provides: CurrentCaller }
>()("fleetfrog/ClientAuthentication", { error: Schema.Union([Denied, StorageUnavailable]) }) {}

const project = ProjectCommand.cases;
const directory = DirectoryChange.cases;
const grant = GrantChange.cases;
const read = HistoryRead.cases;
const manage = ManageHistory.cases;

const session = Schema.Struct(Struct.omit(read.Session.fields, ["_tag"])).check(
  Schema.makeFilter(validSessionWindow),
);

export const LiveProjects = Schema.Struct({
  ...ProjectSnapshot.fields,
  directory: Schema.NullOr(ProjectDirectory),
});

const changeError = Schema.Union([Conflict, ProjectsUnavailable]);

export const ProjectRpcs = RpcGroup.make(
  Rpc.make("ReadProjects", { payload: {}, success: ProjectSnapshot, error: ProjectsUnavailable }),
  Rpc.make("WatchProjects", {
    payload: {},
    success: LiveProjects,
    error: ProjectsUnavailable,
    stream: true,
  }),
  Rpc.make("Create", {
    payload: Struct.omit(project.Create.fields, ["_tag"]),
    success: ProjectReceipt,
    error: EditError,
  }),
  Rpc.make("Rename", {
    payload: Struct.omit(project.Rename.fields, ["_tag"]),
    success: ProjectReceipt,
    error: EditError,
  }),
  Rpc.make("Delete", {
    payload: Struct.omit(project.Delete.fields, ["_tag"]),
    success: ProjectReceipt,
    error: EditError,
  }),
  Rpc.make("Link", {
    payload: Struct.omit(project.Link.fields, ["_tag"]),
    success: ProjectReceipt,
    error: EditError,
  }),
  Rpc.make("Correct", {
    payload: Struct.omit(project.Correct.fields, ["_tag"]),
    success: ProjectReceipt,
    error: EditError,
  }),
  Rpc.make("Unlink", {
    payload: Struct.omit(project.Unlink.fields, ["_tag"]),
    success: ProjectReceipt,
    error: EditError,
  }),
  Rpc.make("AddReference", {
    payload: Struct.omit(project.AddReference.fields, ["_tag"]),
    success: ProjectReceipt,
    error: EditError,
  }),
  Rpc.make("EditReference", {
    payload: Struct.omit(project.EditReference.fields, ["_tag"]),
    success: ProjectReceipt,
    error: EditError,
  }),
  Rpc.make("RemoveReference", {
    payload: Struct.omit(project.RemoveReference.fields, ["_tag"]),
    success: ProjectReceipt,
    error: EditError,
  }),
  Rpc.make("SaveGroup", {
    payload: Struct.omit(directory.SaveGroup.fields, ["_tag"]),
    success: DirectoryReceipt,
    error: changeError,
  }),
  Rpc.make("ArrangeGroups", {
    payload: Struct.omit(directory.ArrangeGroups.fields, ["_tag"]),
    success: DirectoryReceipt,
    error: changeError,
  }),
  Rpc.make("DeleteGroup", {
    payload: Struct.omit(directory.DeleteGroup.fields, ["_tag"]),
    success: DirectoryReceipt,
    error: changeError,
  }),
  Rpc.make("SetAppearance", {
    payload: Struct.omit(directory.SetAppearance.fields, ["_tag"]),
    success: DirectoryReceipt,
    error: changeError,
  }),
  Rpc.make("ListGrants", { payload: {}, success: Schema.Array(ClientGrant) }),
  Rpc.make("IssueGrant", {
    payload: { access: ClientGrant.fields.access },
    success: IssuedGrant,
    error: changeError,
  }),
  Rpc.make("IssueReader", {
    payload: Struct.omit(grant.IssueReader.fields, ["_tag"]),
    success: IssuedGrant,
    error: changeError,
  }),
  Rpc.make("Update", {
    payload: Struct.omit(grant.Update.fields, ["_tag"]),
    success: GrantReceipt,
    error: Schema.Union([Conflict, InvalidSelection, ProjectsUnavailable]),
  }),
  Rpc.make("Revoke", {
    payload: Struct.omit(grant.Revoke.fields, ["_tag"]),
    success: GrantReceipt,
    error: Conflict,
  }),
).middleware(ClientAuthentication);

export const HistoryRpcs = RpcGroup.make(
  Rpc.make("Sessions", {
    payload: Struct.omit(read.Sessions.fields, ["_tag"]),
    success: SessionList,
    error: SearchTimeout,
  }),
  Rpc.make("SessionCounts", {
    payload: Struct.omit(read.SessionCounts.fields, ["_tag"]),
    success: SessionCounts,
    error: SearchTimeout,
  }),
  Rpc.make("Outline", {
    payload: Struct.omit(read.Outline.fields, ["_tag"]),
    success: SessionOutline,
  }),
  Rpc.make("Conversation", {
    payload: Struct.omit(read.Conversation.fields, ["_tag"]),
    success: ConversationPage,
  }),
  Rpc.make("Event", {
    payload: Struct.omit(read.Event.fields, ["_tag"]),
    success: EventBody,
  }),
  Rpc.make("Search", {
    payload: Struct.omit(read.Search.fields, ["_tag"]),
    success: SearchResults,
    error: SearchTimeout,
  }),
  Rpc.make("Usage", {
    payload: UsageRead.fields,
    success: UsageReport,
  }),
  Rpc.make("Session", { payload: session, success: SessionPage }),
  Rpc.make("Permit", {
    payload: Struct.omit(manage.Permit.fields, ["_tag"]),
    success: PermitReceipt,
  }),
  Rpc.make("Move", {
    payload: Struct.omit(manage.Move.fields, ["_tag"]),
    success: MoveReceipt,
    error: changeError,
  }),
  Rpc.make("Purge", {
    payload: Struct.omit(manage.Purge.fields, ["_tag"]),
    success: PurgeReceipt,
  }),
  Rpc.make("Receipts", {
    payload: Struct.omit(manage.Receipts.fields, ["_tag"]),
    success: Schema.Array(PurgeReceipt),
  }),
  Rpc.make("PurgeCount", {
    payload: Struct.omit(manage.PurgeCount.fields, ["_tag"]),
    success: Count,
  }),
  Rpc.make("CollectionCounts", {
    payload: Struct.omit(manage.CollectionCounts.fields, ["_tag"]),
    success: Schema.Array(MachineCollection),
  }),
  Rpc.make("RepositoriesWithoutProject", {
    payload: Struct.omit(manage.RepositoriesWithoutProject.fields, ["_tag"]),
    success: Schema.Array(RepositorySessions),
  }),
  Rpc.make("Limits", { payload: {}, success: Schema.Array(AccountLimits) }),
)
  .annotateRpcs(RequestTrace, "history")
  .middleware(ClientAuthentication);

export const ClientRpcs = ProjectRpcs.merge(HistoryRpcs).annotateRpcs(Rpc.ParseOptions, {
  onExcessProperty: "error",
});
