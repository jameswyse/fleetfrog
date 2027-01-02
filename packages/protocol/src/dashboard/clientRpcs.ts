import { Context, Schema, Struct } from "effect";
import { Rpc, RpcGroup, RpcMiddleware } from "effect/rpc";

import { ActionsPeriod, ActionsResult } from "../domain/actionsUsage.ts";
import {
  ActivityRead,
  ActivityReport,
  FailedCalls,
  FailedCallsRead,
} from "../domain/activityReport.ts";
import { ActiveAlert, PastAlerts, PastAlertsQuery } from "../domain/alert.ts";
import { CleanupQuery } from "../domain/containerCleanup.ts";
import { ContainerControl, ContainerOutcome } from "../domain/containerControl.ts";
import { LogPage, LogQuery } from "../domain/containerLogs.ts";
import { ContainerPage, ContainerQuery } from "../domain/containers.ts";
import { Count } from "../domain/count.ts";
import { FileRequest, FileResult } from "../domain/fileTransfer.ts";
import {
  ConversationPage,
  EditedFiles,
  EventBody,
  HistoryRead,
  LastCommand,
  PromptSteps,
  PromptTotals,
  type ReportedOrigin,
  SearchResults,
  SessionCounts,
  SessionList,
  SessionMatches,
  SessionOutline,
  SessionPage,
  SessionTimeline,
  StartedTotals,
} from "../domain/history.ts";
import {
  InsightOverview,
  InsightSection,
  InsightRequest,
  StoredInsights,
  InsightsReport,
  SkillInsights,
} from "../domain/insights.ts";
import { AccountLimits, PlanLimits } from "../domain/limits.ts";
import { MachineId } from "../domain/machine.ts";
import { CacheChoice, PackageCacheResult } from "../domain/packageCaches.ts";
import { RequestTrace } from "../domain/requestTrace.ts";
import { ServiceQuery } from "../domain/serviceUpdate.ts";
import { StorageUnavailable } from "../domain/storageUnavailable.ts";
import { UsageRead, UsageReport } from "../domain/usage.ts";
import {
  LibraryChanged,
  LibraryRefused,
  LibrarySaving,
  OrganizeLibrary,
  SaveToLibrary,
  UndoInLibrary,
} from "../library/libraryChanges.ts";
import {
  CommentOnLibrary,
  LibraryComment,
  LibraryCommentResult,
} from "../library/libraryComments.ts";
import {
  LibraryFolderPage,
  LibraryMaker,
  LibraryFolders,
  LibraryFound,
  LibraryHistory,
  LibraryOpened,
  LibraryRecent,
  LibraryTreeRead,
} from "../library/libraryEntries.ts";
import {
  LibraryArchiveReceipt,
  LibraryArchiving,
  LibraryChecksumNeeded,
  LibraryCounts,
  LibraryDownload,
  LibraryEdit,
  LibraryFileContent,
  LibraryFileMissing,
  LibraryFileTooLarge,
  LibraryAllowanceExceeded,
  LibraryFull,
  LibraryItem,
  LibraryItemArchived,
  LibraryItemMissing,
  LibraryNeighbours,
  LibraryOnlyVersion,
  LibraryPage,
  LibraryPreview,
  LibraryPreviewRefused,
  LibraryRead,
  LibraryFolderNeedsProject,
  LibraryFolderRename,
  LibraryFolderMissing,
  LibraryFolderTaken,
  LibraryReplacementRefused,
  LibrarySave,
  LibrarySaveProgress,
  LibraryStatus,
  LibraryStorageUsage,
  LibraryUsage,
  LibraryTarget,
  LibraryTrash,
  LibraryUnavailable,
  LibraryVersion,
  LibraryVersionMissing,
  LibraryVersionOutOfDate,
  MissingLibraryFiles,
} from "../library/libraryItem.ts";
import { SavePageStorage } from "../library/pageStorage.ts";
import { ProjectCommand, ProjectReceipt } from "../projects/projectCommand.ts";
import {
  OpenProblems,
  PostProblemUpdate,
  UpdateTarget,
  UpdateVersion,
  ProblemClosing,
  ProblemMerge,
  ProblemReport,
  ProjectProblem,
  RankedProblems,
  ProblemQuery,
  RecordReceipt,
  RecordTarget,
} from "../projects/projectProblem.ts";
import { ProjectSnapshot, RepositoryCopies } from "../projects/projectSnapshot.ts";
import { VisibleMachine } from "../projects/visibleMachine.ts";
import { OwnedMachineSkills } from "../skills/installedSkills.ts";
import {
  FindRepositorySkills,
  ImportReceipt,
  ImportSkills,
  RepositorySkills,
} from "../skills/skillImport.ts";
import {
  AskToPublish,
  DraftReceipt,
  EditDraft,
  PublishSkills,
  RestoreSkills,
  SkillFile,
  SkillSet,
  SkillVersion,
  SkillVersionContents,
} from "../skills/skillSet.ts";
import {
  AppliedSkillUpdate,
  ApplySkillUpdate,
  ReadSkillUpdate,
  SkillSources,
  SkillUpdate,
} from "../skills/skillUpdate.ts";
import { Changes } from "./changeTopic.ts";
import {
  ActionsPage,
  ActionsQuery,
  ActionRequest,
  InvalidAction,
  ActionChanged,
} from "./clientActions.ts";
import { ClientGrant, GrantChange, GrantReceipt, IssuedGrant } from "./clientGrants.ts";
import {
  ApprovedSignIn,
  ClientSignIn,
  ClientSignInApproval,
  ClientSignInReview,
} from "./clientSignIn.ts";
import { FoundNames, NamesRead } from "./foundNames.ts";
import {
  HistoryChange,
  MachineCollection,
  MoveReceipt,
  PurgeReceipt,
  RepositorySessions,
} from "./history.ts";
import { DirectoryChange, DirectoryReceipt, ProjectDirectory } from "./projectDirectory.ts";
import { PullRequestPage, PullRequestQuery } from "./pullRequests.ts";

import type { Effect } from "effect";

import type { Role, UserId } from "../domain/user.ts";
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
    readonly role: Role;
    readonly projects: Check<ProjectSelection>;
    readonly history: Check<ProjectSelection>;
  } & (
    | { readonly _tag: "Owner"; readonly sessionHash?: string; readonly write: Check<void> }
    | {
        readonly _tag: "Grant";
        readonly id: string;
        readonly access: "read" | "edit";
        readonly reportedOrigin?: ReportedOrigin;
        readonly settings: Check<void>;
        readonly fleetActions: Check<void>;
        readonly containers: Check<void>;
        readonly containerControl: Check<void>;
        readonly containerCleanup: Check<void>;
        readonly skillsEdit: Check<void>;
      }
  )
>()("fleetfrog/CurrentCaller") {}
export class ClientAuthentication extends RpcMiddleware.Service<
  ClientAuthentication,
  { provides: CurrentCaller }
>()("fleetfrog/ClientAuthentication", { error: Schema.Union([Denied, StorageUnavailable]) }) {}

const project = ProjectCommand.cases;
const directory = DirectoryChange.cases;
const grant = GrantChange.cases;

export const LiveProjects = Schema.Struct({
  ...ProjectSnapshot.fields,
  directory: Schema.NullOr(ProjectDirectory),
});

export const WatchProjects = Rpc.make("WatchProjects", {
  payload: {},
  success: LiveProjects,
  error: ProjectsUnavailable,
  stream: true,
});

const changeError = Schema.Union([Conflict, ProjectsUnavailable]);
const grantError = Schema.Union([Conflict, InvalidSelection, ProjectsUnavailable]);

export const ProjectRpcs = RpcGroup.make(
  Rpc.make("Guide", { payload: {}, success: Schema.String }),
  Rpc.make("DeleteRecord", {
    payload: {
      ...RecordTarget.fields,
      merged: Schema.optionalKey(Schema.Array(RecordTarget.fields.recordId)),
      updates: Schema.optionalKey(Schema.Array(UpdateVersion)),
    },
    success: RecordTarget,
    error: changeError,
  }).annotate(Changes, ["saves"]),
  Rpc.make("PostProblemUpdate", {
    payload: PostProblemUpdate,
    success: RecordReceipt,
    error: changeError,
  }).annotate(Changes, ["saves"]),
  Rpc.make("EditProblemUpdate", {
    payload: { ...UpdateTarget.fields, text: PostProblemUpdate.fields.text },
    success: UpdateVersion,
    error: changeError,
  }).annotate(Changes, ["saves"]),
  Rpc.make("DeleteProblemUpdate", {
    payload: UpdateTarget,
    success: UpdateVersion,
    error: changeError,
  }).annotate(Changes, ["saves"]),
  Rpc.make("ReportProblem", {
    payload: ProblemReport,
    success: RecordReceipt,
    error: changeError,
  }).annotate(Changes, ["saves"]),
  Rpc.make("CloseProblem", {
    payload: ProblemClosing,
    success: RecordReceipt,
    error: changeError,
  }).annotate(Changes, ["saves"]),
  Rpc.make("MergeProblems", {
    payload: Schema.Struct({
      ...ProblemMerge.fields,
      expectedOpenGroupSize: Schema.optionalKey(Schema.Int),
    }),
    success: ProblemMerge,
    error: changeError,
  }).annotate(Changes, ["saves"]),
  Rpc.make("SeparateProblem", {
    payload: ProblemMerge,
    success: ProblemMerge,
    error: changeError,
  }).annotate(Changes, ["saves"]),
  Rpc.make("ReadProblems", {
    payload: {
      projectId: RecordTarget.fields.projectId,
      recent: Schema.optionalKey(Schema.Boolean),
    },
    success: Schema.Array(ProjectProblem),
    error: ProjectsUnavailable,
  }),
  Rpc.make("RankedProblems", {
    payload: ProblemQuery,
    success: RankedProblems,
    error: ProjectsUnavailable,
  }),
  Rpc.make("OpenProblems", { payload: {}, success: OpenProblems, error: ProjectsUnavailable }),
  Rpc.make("ReadProjects", { payload: {}, success: ProjectSnapshot, error: ProjectsUnavailable }),
  Rpc.make("ReadPullRequests", {
    payload: {
      machine: PullRequestQuery.fields.machine,
      page: Count,
      sort: PullRequestQuery.fields.sort,
      groupByRepo: PullRequestQuery.fields.groupByRepo,
    },
    success: PullRequestPage,
    error: ProjectsUnavailable,
  }),
  Rpc.make("ReadRepositories", {
    payload: {},
    success: Schema.Array(RepositoryCopies),
    error: ProjectsUnavailable,
  }),
  Rpc.make("ReadActionsUsage", {
    payload: { period: Schema.optionalKey(ActionsPeriod) },
    success: ActionsResult,
  }),
  Rpc.make("ReadAlerts", { payload: {}, success: Schema.Array(ActiveAlert) }),
  Rpc.make("ReadPastAlerts", { payload: PastAlertsQuery.fields, success: PastAlerts }),
  Rpc.make("CheckDockerUpdates", {
    payload: { machine: MachineId },
    success: Schema.NullOr(Schema.String),
  }),
  Rpc.make("ReadDockerLogs", { payload: LogQuery.fields, success: LogPage }),
  Rpc.make("RequestServiceUpdate", {
    payload: ServiceQuery.fields,
    success: Schema.Struct({ applied: Schema.String, result: Schema.Unknown, help: Schema.String }),
    error: InvalidAction,
  }),
  Rpc.make("ReadPackageCaches", {
    payload: { machine: CacheChoice.fields.machine },
    success: Schema.Union([
      PackageCacheResult,
      Schema.TaggedStruct("Measuring", { message: Schema.String }),
    ]),
  }),
  Rpc.make("RequestPackageCacheCleanup", {
    payload: CacheChoice.fields,
    success: Schema.Struct({ applied: Schema.String, result: Schema.Unknown, help: Schema.String }),
    error: InvalidAction,
  }),
  Rpc.make("RequestDockerCleanup", {
    payload: CleanupQuery.fields,
    success: Schema.Struct({ applied: Schema.String, result: Schema.Unknown, help: Schema.String }),
    error: InvalidAction,
  }),
  Rpc.make("ControlDocker", { payload: ContainerControl.fields, success: ContainerOutcome }),
  Rpc.make("TransferFiles", { payload: { request: FileRequest }, success: FileResult }),
  Rpc.make("ReadContainers", { payload: ContainerQuery.fields, success: ContainerPage }),
  Rpc.make("ReadMachines", {
    payload: { machine: Schema.optionalKey(VisibleMachine.fields.machineId) },
    success: Schema.Array(VisibleMachine),
    error: ProjectsUnavailable,
  }),
  WatchProjects,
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
  Rpc.make("OrderServices", {
    payload: Struct.omit(project.OrderServices.fields, ["_tag"]),
    success: ProjectReceipt,
    error: EditError,
  }),
  Rpc.make("RemoveReference", {
    payload: Struct.omit(project.RemoveReference.fields, ["_tag"]),
    success: ProjectReceipt,
    error: EditError,
  }),
  Rpc.make("SaveGroups", {
    payload: Struct.omit(directory.SaveGroups.fields, ["_tag"]),
    success: DirectoryReceipt,
    error: changeError,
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
    payload: Struct.omit(grant.IssueGrant.fields, ["_tag"]),
    success: IssuedGrant,
    error: grantError,
  }).annotate(Changes, ["clients"]),
  Rpc.make("Update", {
    payload: Struct.omit(grant.Update.fields, ["_tag"]),
    success: GrantReceipt,
    error: grantError,
  }).annotate(Changes, ["clients", "skills"]),
  Rpc.make("Revoke", {
    payload: Struct.omit(grant.Revoke.fields, ["_tag"]),
    success: GrantReceipt,
    error: Conflict,
  }).annotate(Changes, ["clients", "skills"]),
  Rpc.make("ReviewSignIn", { payload: ClientSignIn.fields, success: ClientSignInReview }),
  Rpc.make("ApproveSignIn", { payload: ClientSignInApproval.fields, success: ApprovedSignIn }),
).middleware(ClientAuthentication);

export const HistoryRpcs = RpcGroup.make(
  Rpc.make("Sessions", {
    payload: HistoryRead.Sessions,
    success: SessionList,
    error: SearchTimeout,
  }),
  Rpc.make("LastSuccessfulCommand", {
    payload: Schema.Struct({ ...HistoryRead.Sessions.fields, words: SessionList.fields.words }),
    success: Schema.NullOr(LastCommand),
    error: SearchTimeout,
  }),
  Rpc.make("SessionCounts", {
    payload: HistoryRead.SessionCounts,
    success: SessionCounts,
    error: SearchTimeout,
  }),
  Rpc.make("RecentSessions", {
    payload: HistoryRead.RecentSessions,
    success: SessionList.fields.sessions,
  }),
  Rpc.make("Outline", {
    payload: HistoryRead.Outline,
    success: SessionOutline,
  }),
  Rpc.make("EditedFiles", {
    payload: HistoryRead.EditedFiles,
    success: EditedFiles,
  }),
  Rpc.make("Conversation", {
    payload: HistoryRead.Conversation,
    success: ConversationPage,
  }),
  Rpc.make("Event", {
    payload: HistoryRead.Event,
    success: EventBody,
  }),
  Rpc.make("PromptTotals", {
    payload: HistoryRead.PromptTotals,
    success: PromptTotals,
  }),
  Rpc.make("StartedTotals", {
    payload: HistoryRead.StartedTotals,
    success: StartedTotals,
  }),
  Rpc.make("PromptSteps", {
    payload: HistoryRead.PromptSteps,
    success: PromptSteps,
  }),
  Rpc.make("Timeline", {
    payload: HistoryRead.Timeline,
    success: SessionTimeline,
  }),
  Rpc.make("Search", {
    payload: HistoryRead.Search,
    success: SearchResults,
    error: SearchTimeout,
  }),
  Rpc.make("SessionMatches", {
    payload: HistoryRead.SessionMatches,
    success: SessionMatches,
    error: SearchTimeout,
  }),
  Rpc.make("Usage", {
    payload: UsageRead.fields,
    success: UsageReport,
  }),
  Rpc.make("StoredInsights", {
    payload: { ...InsightRequest, tab: Schema.optionalKey(InsightSection) },
    success: StoredInsights,
  }),
  Rpc.make("InsightOverview", { payload: InsightRequest, success: InsightOverview }),
  Rpc.make("Insights", {
    payload: { ...InsightRequest, section: Schema.optionalKey(InsightSection) },
    success: InsightsReport,
  }),
  Rpc.make("SkillInsights", { payload: InsightRequest, success: SkillInsights }),
  Rpc.make("Activity", { payload: ActivityRead, success: ActivityReport }),
  Rpc.make("FailedCalls", { payload: FailedCallsRead, success: FailedCalls }),
  Rpc.make("Session", { payload: HistoryRead.Session, success: SessionPage }),
  Rpc.make("Move", {
    payload: HistoryChange.Move,
    success: MoveReceipt,
    error: changeError,
  }).annotate(Changes, ["sessions"]),
  Rpc.make("Purge", {
    payload: HistoryChange.Purge,
    success: PurgeReceipt,
    error: Conflict,
  }).annotate(Changes, ["saves", "sessions"]),
  Rpc.make("PurgeCount", {
    payload: {},
    success: Count,
  }),
  Rpc.make("CollectionCounts", {
    payload: {},
    success: Schema.Array(MachineCollection),
  }),
  Rpc.make("RepositoriesWithoutProject", {
    payload: {},
    success: Schema.Array(RepositorySessions),
  }),
  Rpc.make("PlanLimits", { payload: {}, success: Schema.Array(PlanLimits) }),
  Rpc.make("Limits", { payload: {}, success: Schema.Array(AccountLimits) }),
  Rpc.make("RefreshLimits", { payload: {} }).annotate(Changes, ["limits"]),
)
  .annotateRpcs(RequestTrace, "history")
  .middleware(ClientAuthentication);

const missing = Schema.Union([LibraryItemMissing, LibraryVersionMissing]);

export const LibraryRpcs = RpcGroup.make(
  Rpc.make("LibraryItems", {
    payload: LibraryRead.Items,
    success: LibraryPage,
    error: SearchTimeout,
  }),
  Rpc.make("LibraryCounts", {
    payload: LibraryRead.Counts,
    success: LibraryCounts,
    error: SearchTimeout,
  }),
  Rpc.make("LibraryItem", { payload: LibraryRead.Item, success: LibraryItem, error: missing }),
  Rpc.make("SavePageStorage", {
    payload: SavePageStorage,
    success: Schema.NullOr(Schema.Int),
    error: Schema.Union([LibraryItemMissing, Conflict]),
  }),
  Rpc.make("ReadLibraryFile", {
    payload: LibraryRead.File,
    success: Schema.NullOr(LibraryFileContent),
    error: Schema.Union([LibraryFileMissing, LibraryUnavailable]),
  }),
  Rpc.make("DownloadFromLibrary", {
    payload: LibraryVersion,
    success: LibraryDownload,
    error: LibraryVersionMissing,
  }),
  Rpc.make("ShowFromLibrary", {
    payload: LibraryVersion,
    success: LibraryDownload,
    error: LibraryVersionMissing,
  }),
  Rpc.make("LibraryNeighbours", {
    payload: LibraryRead.Neighbours,
    success: LibraryNeighbours,
    error: Schema.Union([LibraryItemMissing, SearchTimeout]),
  }),
  Rpc.make("LibraryStatus", { payload: {}, success: LibraryStatus }),
  Rpc.make("LibrarySpace", {
    payload: { all: Schema.Boolean },
    success: Schema.Union([
      Schema.Struct({ ...LibraryStorageUsage.fields, ...LibraryStatus.fields }),
      LibraryUsage,
    ]),
  }),
  Rpc.make("StartLibrarySave", {
    payload: LibrarySave,
    success: LibrarySaveProgress,
    error: Schema.Union([
      Conflict,
      LibraryChecksumNeeded,
      LibraryFileTooLarge,
      LibraryAllowanceExceeded,
      LibraryFull,
      LibraryItemMissing,
      LibraryRefused,
      LibraryUnavailable,
      LibraryVersionOutOfDate,
      ProjectsUnavailable,
    ]),
  }),
  Rpc.make("CancelLibrarySave", { payload: { save: LibrarySave.fields.save } }),
  Rpc.make("RenameLibraryFolder", {
    payload: LibraryFolderRename,
    error: Schema.Union([LibraryFolderMissing, LibraryFolderTaken, ProjectsUnavailable]),
  }).annotate(Changes, ["saves"]),
  Rpc.make("EditLibraryItem", {
    payload: LibraryEdit,
    error: Schema.Union([LibraryFolderNeedsProject, LibraryItemMissing, ProjectsUnavailable]),
  }).annotate(Changes, ["saves"]),
  Rpc.make("ArchiveLibraryItem", {
    payload: LibraryArchiving,
    success: LibraryArchiveReceipt,
    error: Schema.Union([LibraryItemArchived, LibraryItemMissing, LibraryReplacementRefused]),
  }).annotate(Changes, ["saves"]),
  Rpc.make("UnarchiveLibraryItem", {
    payload: { item: LibraryArchiving.fields.item },
    error: LibraryItemMissing,
  }).annotate(Changes, ["saves"]),
  Rpc.make("SaveLibraryPreview", {
    payload: LibraryPreview,
    error: Schema.Union([missing, LibraryPreviewRefused]),
  }).annotate(Changes, ["saves"]),
  Rpc.make("LibraryTrash", { payload: {}, success: LibraryTrash }),
  Rpc.make("TrashFromLibrary", {
    payload: LibraryTarget,
    error: Schema.Union([missing, LibraryOnlyVersion]),
  }).annotate(Changes, ["saves"]),
  Rpc.make("RestoreToLibrary", { payload: LibraryTarget, error: missing }).annotate(Changes, [
    "saves",
  ]),
  Rpc.make("EraseFromLibrary", { payload: LibraryTarget, error: missing }).annotate(Changes, [
    "saves",
  ]),
  Rpc.make("MissingLibraryFiles", { payload: {}, success: MissingLibraryFiles }),
).middleware(ClientAuthentication);

const saveRefused = [
  Conflict,
  LibraryAllowanceExceeded,
  LibraryChecksumNeeded,
  LibraryFileTooLarge,
  LibraryFull,
  LibraryRefused,
  LibraryUnavailable,
  ProjectsUnavailable,
] as const;

const changeRefused = Schema.Union([Conflict, LibraryRefused, ProjectsUnavailable]);

export const LibraryTreeRpcs = RpcGroup.make(
  Rpc.make("LibraryAuthors", { payload: {}, success: Schema.Array(LibraryMaker) }),
  Rpc.make("LibraryComments", {
    payload: { id: LibraryTreeRead.Entry.fields.id },
    success: Schema.Array(LibraryComment),
    error: LibraryItemMissing,
  }),
  Rpc.make("CommentOnLibrary", {
    payload: CommentOnLibrary,
    success: LibraryCommentResult,
    error: Schema.Union([LibraryItemMissing, LibraryVersionMissing, InvalidAction]),
  }),
  Rpc.make("LibraryFolders", { payload: {}, success: LibraryFolders }),
  Rpc.make("LibraryFolder", {
    payload: LibraryTreeRead.Folder,
    success: LibraryFolderPage,
    error: LibraryItemMissing,
  }),
  Rpc.make("RecentInLibrary", { payload: {}, success: LibraryRecent }),
  Rpc.make("SearchLibrary", {
    payload: LibraryTreeRead.Search,
    success: LibraryFound,
    error: Schema.Union([LibraryItemMissing, SearchTimeout]),
  }),
  Rpc.make("OpenFromLibrary", {
    payload: LibraryTreeRead.Entry,
    success: LibraryOpened,
    error: missing,
  }),
  Rpc.make("MarkLibraryOpened", { payload: { id: LibraryTreeRead.Entry.fields.id } }),
  Rpc.make("LibraryHistory", {
    payload: LibraryTreeRead.History,
    success: LibraryHistory,
    error: LibraryItemMissing,
  }),
  Rpc.make("SaveToLibrary", {
    payload: SaveToLibrary,
    success: LibrarySaving,
    error: Schema.Union(saveRefused),
  }),
  Rpc.make("OrganizeLibrary", {
    payload: OrganizeLibrary,
    success: LibraryChanged,
    error: changeRefused,
  }).annotate(Changes, ["saves"]),
  Rpc.make("UndoInLibrary", {
    payload: UndoInLibrary,
    success: LibraryChanged,
    error: changeRefused,
  }).annotate(Changes, ["saves"]),
).middleware(ClientAuthentication);

export const NameRpcs = RpcGroup.make(
  Rpc.make("FindNames", { payload: NamesRead.Find, success: FoundNames }),
  Rpc.make("ReadNames", { payload: NamesRead.Known, success: FoundNames }),
)
  .annotateRpcs(RequestTrace, "history")
  .middleware(ClientAuthentication);

export const ActionRpcs = RpcGroup.make(
  Rpc.make("Actions", { payload: ActionsQuery, success: ActionsPage, error: InvalidAction }),
  Rpc.make("Act", {
    payload: ActionRequest,
    success: Schema.Struct({
      applied: Schema.String,
      batchId: Schema.optionalKey(Schema.String),
      result: Schema.optionalKey(Schema.Unknown),
      help: Schema.optionalKey(Schema.String),
    }),
    error: Schema.Union([InvalidAction, ActionChanged]),
  }),
).middleware(ClientAuthentication);

const skillsChanged = Schema.Union([InvalidAction, ActionChanged]);

export const SkillRpcs = RpcGroup.make(
  Rpc.make("ReadSkills", { payload: {}, success: SkillSet }),
  Rpc.make("ReadMachineSkills", { payload: {}, success: OwnedMachineSkills }),
  Rpc.make("ReadSkillVersion", {
    payload: { version: SkillVersion.fields.number },
    success: SkillVersionContents,
    error: InvalidAction,
  }),
  Rpc.make("ReadSkillFile", {
    payload: { checksum: SkillFile.fields.checksum },
    success: Schema.Uint8ArrayFromBase64,
    error: InvalidAction,
  }),
  Rpc.make("EditSkillsDraft", {
    payload: EditDraft,
    success: DraftReceipt,
    error: skillsChanged,
  }).annotate(Changes, ["skills"]),
  Rpc.make("PublishSkills", {
    payload: PublishSkills,
    success: SkillVersion,
    error: skillsChanged,
  }).annotate(Changes, ["skills"]),
  Rpc.make("RestoreSkills", {
    payload: RestoreSkills,
    success: SkillVersion,
    error: skillsChanged,
  }).annotate(Changes, ["skills"]),
  Rpc.make("FindRepositorySkills", {
    payload: FindRepositorySkills,
    success: RepositorySkills,
    error: InvalidAction,
  }),
  Rpc.make("ImportSkills", {
    payload: ImportSkills,
    success: ImportReceipt,
    error: InvalidAction,
  }).annotate(Changes, ["skills"]),
  Rpc.make("ReadSkillSources", { payload: {}, success: SkillSources }),
  Rpc.make("CheckSkillSources", { payload: {}, success: SkillSources }).annotate(Changes, [
    "skills",
  ]),
  Rpc.make("ReadSkillUpdate", {
    payload: ReadSkillUpdate,
    success: SkillUpdate,
    error: InvalidAction,
  }),
  Rpc.make("ApplySkillUpdate", {
    payload: ApplySkillUpdate,
    success: AppliedSkillUpdate,
    error: skillsChanged,
  }).annotate(Changes, ["skills"]),
  Rpc.make("RequestSkillsPublish", {
    payload: AskToPublish,
    success: Schema.Struct({ applied: Schema.String, result: Schema.Unknown, help: Schema.String }),
    error: InvalidAction,
  }).annotate(Changes, ["skills"]),
).middleware(ClientAuthentication);

export const ClientRpcs = ProjectRpcs.merge(
  HistoryRpcs,
  LibraryRpcs,
  LibraryTreeRpcs,
  NameRpcs,
  ActionRpcs,
  SkillRpcs,
);
