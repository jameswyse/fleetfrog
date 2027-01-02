import { Option, Predicate, Schema, SchemaGetter } from "effect";
import { Route } from "effect/ui";

import { MachineFilter } from "#/features/fleet/fleetView.ts";
import { LibraryType } from "#/features/library/libraryTypes.ts";
import { ChosenGroup } from "#/features/overview/overviewSections.ts";
import { ProjectFilter } from "#/features/projects/projectsView.ts";
import { ProjectTab } from "#/features/projects/projectTabs.ts";
import { SessionPeriod } from "#/features/sessions/sessionDates.ts";
import { StepName } from "#/features/sessions/timeline/timelineRows.ts";
import { SkillFilter, SkillGroup, SkillSort } from "#/features/skills/skillFilters.ts";
import { syncToT3Code } from "#/features/t3Projects/t3ProjectCopy.ts";
import { approvalPath } from "@fleetfrog/protocol/dashboard/approvals";
import { authorizePath, ClientSignIn } from "@fleetfrog/protocol/dashboard/clientSignIn";
import { WorkFilter } from "@fleetfrog/protocol/dashboard/localWork";
import { OutcomeKind } from "@fleetfrog/protocol/domain/action";
import { BatchId } from "@fleetfrog/protocol/domain/activity";
import { AlertCondition, AlertId } from "@fleetfrog/protocol/domain/alert";
import { BranchKey } from "@fleetfrog/protocol/domain/branchKey";
import { CalendarDay } from "@fleetfrog/protocol/domain/calendarDay";
import { ResourceKind } from "@fleetfrog/protocol/domain/containers";
import { Count } from "@fleetfrog/protocol/domain/count";
import {
  BodyWindow,
  HistoryRead,
  HistoryTool,
  ProjectId,
  SessionId,
  identifier,
  maxSearchLength,
} from "@fleetfrog/protocol/domain/history";
import { ActivityKind } from "@fleetfrog/protocol/domain/hubEvent";
import { InsightSection } from "@fleetfrog/protocol/domain/insights";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { ReadingRange } from "@fleetfrog/protocol/domain/machineReading";
import {
  ChartedMetric,
  UsageMeasure,
  UsageRange,
  UsageSort,
} from "@fleetfrog/protocol/domain/preferences";
import { RepositoryKey } from "@fleetfrog/protocol/domain/repositoryIdentity";
import { RepositoryGroupId, RepositorySort } from "@fleetfrog/protocol/domain/repositoryLayout";
import { UsageDay, UsageGrouping } from "@fleetfrog/protocol/domain/usage";
import { UserId } from "@fleetfrog/protocol/domain/user";
import { LibraryMaker } from "@fleetfrog/protocol/library/libraryEntries";
import { FilePath } from "@fleetfrog/protocol/library/libraryFiles";
import { LibraryFolderPath, LibraryRead } from "@fleetfrog/protocol/library/libraryItem";
import { pairingPagePath, PairingRequest } from "@fleetfrog/protocol/pairing/browserPairing";
import { ClosedAs, ProblemSort, ProjectProblem } from "@fleetfrog/protocol/projects";
import { ItemName, SkillFilePath } from "@fleetfrog/protocol/skills/skillSet";

const auditLog = {
  kinds: Schema.optionalKey(Schema.fromJsonString(Schema.Array(ActivityKind))),
  people: Schema.optionalKey(Schema.fromJsonString(Schema.Array(UserId))),
  machines: Schema.optionalKey(Schema.fromJsonString(Schema.Array(MachineId))),
  repositories: Schema.optionalKey(Schema.fromJsonString(Schema.Array(RepositoryKey))),
  outcomes: Schema.optionalKey(Schema.fromJsonString(Schema.Array(OutcomeKind))),
  before: Schema.optionalKey(Schema.DateTimeUtcFromString),
  batch: Schema.optionalKey(BatchId),
};

const retiredHistory = {
  view: Schema.optionalKey(Schema.Literals(["sessions", "sources"])),
  list: Schema.optionalKey(Schema.Union([Schema.Literal("all"), ProjectId])),
  session: Schema.optionalKey(SessionId),
  from: Schema.optionalKey(BodyWindow.fields.ordinal),
  event: Schema.optionalKey(BodyWindow.fields.ordinal),
};

const retired = Schema.optionalKey(Schema.Never);
const compare = Schema.optionalKey(Schema.Literal(true));

const parseJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));

const searchText = Schema.String.pipe(
  Schema.decodeTo(Schema.String, {
    decode: SchemaGetter.transform((text) => {
      const parsed = parseJson(text);

      return Option.isSome(parsed) && Predicate.isString(parsed.value) ? parsed.value : text;
    }),
    encode: SchemaGetter.transform((text) =>
      Option.isSome(parseJson(text)) ? JSON.stringify(text) : text,
    ),
  }),
);

const orNone = <Value extends string>(value: Schema.Codec<Value, string>) =>
  Schema.Union([
    Schema.Literal("none").pipe(
      Schema.decodeTo(Schema.Null, {
        decode: SchemaGetter.transform(() => null),
        encode: SchemaGetter.transform(() => "none" as const),
      }),
    ),
    value,
  ]);

const shownItem = {
  standalone: Schema.optionalKey(Schema.Literal(true)),
  file: Schema.optionalKey(FilePath),
  project: Schema.optionalKey(ProjectId),
};

const { item, version } = LibraryRead.Item.fields;
const LibraryFolders = Schema.Array(Schema.NullOr(LibraryFolderPath));

const failure = Schema.optionalKey(Schema.String);

const shownRepository = {
  filter: Schema.optionalKey(Schema.Literals(["changes", "out-of-sync"])),
  repo: Schema.optionalKey(RepositoryKey),
  machine: Schema.optionalKey(MachineId),
  path: Schema.optionalKey(Schema.String),
};

export const CopyState = Schema.Literals([
  "finished",
  "edits",
  "merged",
  "main",
  "worktrees",
  "rebuildable",
]);

export const CopyAge = Schema.Literals(["7", "30", "90"]);
export const CopySort = Schema.Literals(["oldest", "rebuildable", "repo"]);

export const ArchiveKind = Schema.Literals(["local", "shared"]);
export const TrashKind = Schema.Literals(["checkout", "branch", "stash"]);

export const MachineTab = Schema.Literals(["repos", "disk", "files", "settings"]);
export type MachineTab = typeof MachineTab.Type;

export const insightNames = {
  turns: "Turns & models",
  tools: "Tools",
  skills: "Skills",
} satisfies Record<InsightSection, string>;

const reportFilters = {
  range: Schema.optionalKey(UsageRange),
  from: Schema.optionalKey(UsageDay),
  to: Schema.optionalKey(UsageDay),
  project: Schema.optionalKey(orNone(ProjectId)),
  repository: Schema.optionalKey(orNone(RepositoryKey)),
  machine: Schema.optionalKey(MachineId),
  model: Schema.optionalKey(orNone(identifier)),
  agent: Schema.optionalKey(HistoryTool),
};

const comparison = { view: Schema.optionalKey(Schema.Literal("formatted")) };

const usageOptions = {
  by: Schema.optionalKey(UsageGrouping),
  measure: Schema.optionalKey(UsageMeasure),
  branch: Schema.optionalKey(orNone(BranchKey)),
  sort: Schema.optionalKey(UsageSort),
  order: Schema.optionalKey(Schema.Literal("ascending")),
};

const insightSearch = {
  ...reportFilters,
  tab: Schema.optionalKey(InsightSection),
  by: Schema.optionalKey(Schema.Literal("week")),
  sort: Schema.optionalKey(Schema.Literals(["count", "failed"])),
  skillSort: Schema.optionalKey(Schema.Literals(["loads", "repeats", "latest"])),
  skills: Schema.optionalKey(Schema.Literal("all")),
  tools: Schema.optionalKey(Schema.Literal("all")),
  models: Schema.optionalKey(Schema.Literal("all")),
  time: Schema.optionalKey(Schema.Literal("all")),
};

export const SessionOrigin = Schema.Struct({
  project: Schema.optionalKey(ProjectId),
  from: Schema.optionalKey(Schema.Literals(["usage", "library", "insights"])),
  insights: Schema.optionalKey(Schema.fromJsonString(Schema.Struct(insightSearch))),
  usage: Schema.optionalKey(
    Schema.fromJsonString(Schema.Struct({ ...usageOptions, ...reportFilters })),
  ),
});
export type SessionOrigin = typeof SessionOrigin.Type;

const gridOptions = {
  search: {
    ...shownRepository,
    filter: Schema.optionalKey(Schema.Literals(["changes", "out-of-sync", "hidden"])),
    mode: retired,
    sessions: Schema.optionalKey(Schema.Literal(true)),
    q: Schema.optionalKey(searchText),
    tab: Schema.optionalKey(Schema.Literal("about")),
    summary: Schema.optionalKey(Schema.Literal(true)),
  },
};

export const AppRoute = Route.union({
  Login: Route.make("/login", { search: { redirect: Schema.optionalKey(Schema.String), failure } }),
  SetUp: Route.make("/set-up"),
  MobileSignIn: Route.make("/mobile/connect", {
    search: {
      challenge: Schema.String,
      state: Schema.String,
      notifications: Schema.optionalKey(Schema.Literal("1")),
    },
  }),
  ClientSignIn: Route.make(authorizePath, { search: ClientSignIn.fields }),
  Approval: Route.make(approvalPath(":id"), { params: { id: Schema.String } }),
  Home: Route.make("/"),
  Containers: Route.make("/containers", {
    search: {
      machine: Schema.optionalKey(MachineId),
      kind: Schema.optionalKey(ResourceKind),
      on: Schema.optionalKey(MachineId),
      item: Schema.optionalKey(Schema.String),
      logs: Schema.optionalKey(Schema.Literals(["panel", "full"])),
      summary: Schema.optionalKey(Schema.Literal(true)),
    },
  }),
  Repositories: Route.make("/repos", gridOptions),
  RepositoryGrid: Route.make("/repos/grid", gridOptions),
  LocalWork: Route.make("/repos/local-work", {
    search: {
      q: Schema.optionalKey(searchText),
      filter: Schema.optionalKey(WorkFilter),
      machine: Schema.optionalKey(MachineId),
      project: Schema.optionalKey(ProjectId),
      page: Schema.optionalKey(Count),
    },
  }),
  PullRequests: Route.make("/repos/pull-requests", {
    search: {
      q: Schema.optionalKey(searchText),
      all: Schema.optionalKey(Schema.Literal(true)),
      machine: Schema.optionalKey(MachineId),
      project: Schema.optionalKey(ProjectId),
      group: Schema.optionalKey(RepositoryGroupId),
      page: Schema.optionalKey(Count),
    },
  }),
  CleanUp: Route.make("/repos/clean-up", {
    search: {
      q: Schema.optionalKey(searchText),
      machine: Schema.optionalKey(MachineId),
      sort: Schema.optionalKey(CopySort),
      show: Schema.optionalKey(CopyState),
      age: Schema.optionalKey(CopyAge),
    },
  }),
  Archive: Route.make("/repos/archive", {
    search: {
      q: Schema.optionalKey(searchText),
      machine: Schema.optionalKey(MachineId),
      kind: Schema.optionalKey(ArchiveKind),
    },
  }),
  RepositoryTrash: Route.make("/repos/trash", {
    search: {
      q: Schema.optionalKey(searchText),
      machine: Schema.optionalKey(MachineId),
      kind: Schema.optionalKey(TrashKind),
    },
  }),
  Projects: Route.make("/projects", {
    search: {
      tab: Schema.optionalKey(Schema.Literal("problems")),
      project: Schema.optionalKey(ProjectId),
      status: Schema.optionalKey(ProjectProblem.fields.status),
      sort: Schema.optionalKey(ProblemSort),
      group: Schema.optionalKey(ChosenGroup),
      q: Schema.optionalKey(searchText),
      filters: Schema.optionalKey(Schema.fromJsonString(Schema.Array(ProjectFilter))),
    },
  }),
  SyncToT3Code: Route.make("/projects/sync-to-t3-code"),
  Project: Route.make("/projects/:projectId", {
    params: { projectId: ProjectId },
    search: {
      ...shownRepository,
      q: Schema.optionalKey(searchText),
      repoSort: Schema.optionalKey(RepositorySort),
      ...usageOptions,
      range: reportFilters.range,
      repository: reportFilters.repository,
      model: reportFilters.model,
      agent: reportFilters.agent,
      tab: Schema.optionalKey(ProjectTab),
      status: Schema.optionalKey(ClosedAs),
      problem: Schema.optionalKey(ProjectProblem.fields.problemId),
      authors: Schema.optionalKey(Schema.fromJsonString(Schema.Array(LibraryMaker))),
      pinned: Schema.optionalKey(Schema.Literal(true)),
      type: Schema.optionalKey(LibraryType),
      folders: Schema.optionalKey(Schema.fromJsonString(LibraryFolders)),
      machines: Schema.optionalKey(Schema.fromJsonString(Schema.Array(Schema.NullOr(MachineId)))),
      agents: Schema.optionalKey(Schema.fromJsonString(Schema.Array(HistoryTool))),
      period: Schema.optionalKey(SessionPeriod),
      from: Schema.optionalKey(CalendarDay),
      to: Schema.optionalKey(CalendarDay),
      edited: HistoryRead.Sessions.fields.edited,
      folder: HistoryRead.Sessions.fields.folder,
      archived: Schema.optionalKey(Schema.Literal(true)),
    },
  }),
  History: Route.make("/history", { search: retiredHistory }),
  Sessions: Route.make("/sessions", {
    search: {
      group: Schema.optionalKey(ChosenGroup),
      projects: Schema.optionalKey(Schema.fromJsonString(Schema.Array(Schema.NullOr(ProjectId)))),
      machines: Schema.optionalKey(Schema.fromJsonString(Schema.Array(MachineId))),
      agents: Schema.optionalKey(Schema.fromJsonString(Schema.Array(HistoryTool))),
      period: Schema.optionalKey(SessionPeriod),
      from: Schema.optionalKey(CalendarDay),
      to: Schema.optionalKey(CalendarDay),
      edited: HistoryRead.Sessions.fields.edited,
      folder: HistoryRead.Sessions.fields.folder,
      repository: HistoryRead.Sessions.fields.repository,
    },
  }),
  Session: Route.make("/sessions/:session", {
    params: { session: SessionId },
    search: {
      at: Schema.optionalKey(BodyWindow.fields.ordinal),
      numbering: Schema.optionalKey(Count),
      offset: Schema.optionalKey(BodyWindow.fields.offset),
      length: Schema.optionalKey(Count.check(Schema.isLessThanOrEqualTo(maxSearchLength))),
      view: Schema.optionalKey(Schema.Literals(["timeline", "sessions", "saved"])),
      step: Schema.optionalKey(StepName),
      subagent: Schema.optionalKey(SessionId),
      ...SessionOrigin.fields,
    },
  }),
  Library: Route.make("/library", {
    search: {
      browse: Schema.optionalKey(Schema.Literals(["folders", "projects", "trash"])),
      directory: Schema.optionalKey(item),
      authors: Schema.optionalKey(Schema.fromJsonString(Schema.Array(LibraryMaker))),
      pinned: Schema.optionalKey(Schema.Literal(true)),
      type: Schema.optionalKey(LibraryType),
      folders: Schema.optionalKey(Schema.fromJsonString(LibraryFolders)),
      projects: Schema.optionalKey(Schema.fromJsonString(Schema.Array(Schema.NullOr(ProjectId)))),
      machines: Schema.optionalKey(Schema.fromJsonString(Schema.Array(Schema.NullOr(MachineId)))),
      period: Schema.optionalKey(SessionPeriod),
      from: Schema.optionalKey(CalendarDay),
      to: Schema.optionalKey(CalendarDay),
      archived: Schema.optionalKey(Schema.Literal(true)),
    },
  }),
  LibraryTrash: Route.make("/library/trash"),
  LibraryItem: Route.make("/library/:item", {
    params: { item },
    search: shownItem,
  }),
  LibraryVersion: Route.make("/library/:item/versions/:version", {
    params: { item, version: Schema.requiredKey(version) },
    search: shownItem,
  }),
  LibraryCompare: Route.make("/library/:item/compare", {
    params: { item },
    search: {
      from: Schema.requiredKey(version),
      to: Schema.requiredKey(version),
      view: Schema.optionalKey(Schema.Literal("formatted")),
      project: shownItem.project,
    },
  }),
  Skills: Route.make("/skills", {
    search: {
      q: Schema.optionalKey(searchText),
      show: Schema.optionalKey(SkillFilter),
      sort: Schema.optionalKey(SkillSort),
      all: Schema.optionalKey(Schema.fromJsonString(Schema.Array(SkillGroup))),
    },
  }),
  SkillsDraft: Route.make("/skills/draft", { search: comparison }),
  SkillsReview: Route.make("/skills/draft/publish", { search: comparison }),
  SkillsMachines: Route.make("/skills/machines", {
    search: {
      show: Schema.optionalKey(Schema.Literal("attention")),
      machine: Schema.optionalKey(MachineId),
    },
  }),
  SkillsVersions: Route.make("/skills/versions"),
  SkillsVersion: Route.make("/skills/versions/:version", {
    params: { version: Schema.requiredKey(version) },
    search: comparison,
  }),
  Skill: Route.make("/skills/set/:name", {
    params: { name: ItemName },
    search: {
      file: Schema.optionalKey(SkillFilePath),
      version: Schema.optionalKey(version),
    },
  }),
  SkillEdit: Route.make("/skills/set/:name/edit/*", { params: { name: ItemName } }),
  SkillUpdate: Route.make("/skills/set/:name/update", {
    params: { name: ItemName },
    search: comparison,
  }),
  Insights: Route.make("/insights", { search: insightSearch }),
  Usage: Route.make("/usage", {
    search: {
      ...usageOptions,
      ...reportFilters,
      source: Schema.optionalKey(Schema.Literal("actions")),
    },
  }),
  Limits: Route.make("/limits"),
  Alerts: Route.make("/alerts", {
    search: {
      alert: Schema.optionalKey(AlertId),
      conditions: Schema.optionalKey(Schema.fromJsonString(Schema.Array(AlertCondition))),
      machines: Schema.optionalKey(Schema.fromJsonString(Schema.Array(MachineId))),
    },
  }),
  Account: Route.make("/account", { search: { failure } }),
  RetiredActivity: Route.make("/activity", { search: auditLog }),
  RetiredRunning: Route.make("/activity/running", { search: auditLog }),
  Trash: Route.make("/trash"),
  Cleanup: Route.make("/cleanup"),
  CleanupArchive: Route.make("/cleanup/archive"),
  CleanupTrash: Route.make("/cleanup/trash"),
  Settings: Route.make("/settings"),
  About: Route.make("/settings/about"),
  Scanning: Route.make("/settings/scanning"),
  AgentSettings: Route.make("/settings/agents", {
    search: { machine: Schema.optionalKey(MachineId) },
  }),
  SessionSettings: Route.make("/settings/sessions"),
  ClientSettings: Route.make("/settings/clients"),
  LibrarySettings: Route.make("/settings/library"),
  BackupSettings: Route.make("/settings/backups"),
  GithubSettings: Route.make("/settings/github"),
  BoatSettings: Route.make("/settings/boat"),
  ExeDevSettings: Route.make("/settings/exe-dev"),
  FlySettings: Route.make("/settings/fly"),
  TailscaleSettings: Route.make("/settings/tailscale"),
  TracingSettings: Route.make("/settings/tracing"),
  AlertSettings: Route.make("/settings/alerts"),
  CleanupSettings: Route.make("/settings/cleanup"),
  AutomationSettings: Route.make("/settings/automation"),
  PriceSettings: Route.make("/settings/prices"),
  AuditLog: Route.make("/settings/audit-log", { search: auditLog }),
  Running: Route.make("/settings/audit-log/running", { search: auditLog }),
  Authentication: Route.make("/settings/authentication", { search: { failure } }),
  Users: Route.make("/settings/authentication/users"),
  Oidc: Route.make("/settings/authentication/oidc"),
  Fleet: Route.make("/fleet", {
    search: {
      group: Schema.optionalKey(ChosenGroup),
      q: Schema.optionalKey(searchText),
      filters: Schema.optionalKey(Schema.fromJsonString(Schema.Array(MachineFilter))),
      compare,
    },
  }),
  ConnectMachine: Route.make(pairingPagePath, {
    search: {
      ...PairingRequest.fields,
      answer: Schema.optionalKey(Schema.Literals(["approved", "declined"])),
      machine: Schema.optionalKey(MachineId),
      approvedAt: Schema.optionalKey(Schema.Int),
    },
  }),
  Pair: Route.make("/fleet/pair", { search: { machine: Schema.optionalKey(MachineId) } }),
  RetiredVersions: Route.make("/fleet/versions"),
  Machine: Route.make("/fleet/:machineId", {
    params: { machineId: MachineId },
    search: {
      tab: Schema.optionalKey(MachineTab),
      transfer: Schema.optionalKey(Schema.String.check(Schema.isUUID())),
      compare,
      metric: Schema.optionalKey(ChartedMetric),
      range: Schema.optionalKey(ReadingRange),
      measure: Schema.optionalKey(UsageMeasure),
    },
  }),
  NotFound: Route.make("/*"),
});
export type AppRoute = typeof AppRoute.Type;

export const libraryTrashId = "library";
export const libraryTrashHref = AppRoute.Library.href({ search: { browse: "trash" } });

export const titles = {
  Home: "Home",
  Containers: "Containers",
  Repositories: "Repos",
  RepositoryGrid: "Repos",
  LocalWork: "Repos",
  CleanUp: "Repos",
  PullRequests: "Repos",
  RepositoryTrash: "Repos",
  Alerts: "Alerts",
  Account: "Profile",
  RetiredActivity: "Audit log",
  RetiredRunning: "Running",
  AuditLog: "Audit log",
  Running: "Running",
  Archive: "Archive",
  Trash: "Trash",
  About: "About",
  Scanning: "Scanning",
  GithubSettings: "GitHub",
  BoatSettings: "Boat",
  ExeDevSettings: "exe.dev",
  FlySettings: "Fly.io",
  TailscaleSettings: "Tailscale",
  AlertSettings: "Alerts",
  CleanupSettings: "Cleanup",
  AutomationSettings: "Automation",
  TracingSettings: "Tracing",
  PriceSettings: "Prices",
  AgentSettings: "Agents",
  SessionSettings: "Sessions",
  LibrarySettings: "Library",
  BackupSettings: "Backups",
  ClientSettings: "Clients",
  Authentication: "Sign-in",
  Users: "Users",
  Oidc: "OpenID Connect",
  Fleet: "Fleet",
  Machine: "Machine",
  Pair: "Add a machine",
  RetiredVersions: "Fleet",

  Login: "Sign in",
  SetUp: "Set up your account",
  MobileSignIn: "Connect the app",
  ClientSignIn: "Connect a client",
  ConnectMachine: "Add a machine",
  Approval: "Approve a request",
  History: "Sessions",
  Sessions: "Sessions",
  Session: "Session",
  Library: "Library",
  LibraryTrash: "Trash",
  LibraryItem: "Library item",
  LibraryVersion: "Library item",
  LibraryCompare: "Compare versions",
  Skills: "Skills",
  SkillsDraft: "Skills draft",
  SkillsReview: "Publish skills",
  SkillsMachines: "Skills on machines",
  SkillsVersions: "Skill versions",
  SkillsVersion: "Skill version",
  Skill: "Skill",
  SkillEdit: "Edit skill",
  SkillUpdate: "Skill update",
  Usage: "Usage",
  Limits: "Limits",
  Insights: "Insights",
  Projects: "Projects",
  Project: "Project",
  SyncToT3Code: syncToT3Code,
  Settings: "Settings",
  Cleanup: "Trash",
  CleanupArchive: "Archive",
  CleanupTrash: "Trash",
  NotFound: "Page not found",
} satisfies Record<AppRoute["_tag"], string>;

export function besideSettingsMenu(route: AppRoute) {
  return /^\/(settings|account)(\/|$)/u.test(AppRoute.printPath(route));
}

export const routing = { routes: AppRoute, restore: false } as const;
