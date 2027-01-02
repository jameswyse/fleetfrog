import { Array, Effect, Schema, SchemaGetter, Struct } from "effect";

import { LibrarySort } from "../library/libraryItem.ts";
import { addDays } from "./calendarDay.ts";
import { ProjectId, SessionOrder } from "./history.ts";
import { MachineId } from "./machine.ts";
import { ReadingRange } from "./machineReading.ts";
import { UsageGrouping } from "./usage.ts";

export const ColorScheme = Schema.Literals(["system", "light", "dark"]);
export type ColorScheme = typeof ColorScheme.Type;

function columnOrder<const Column extends string>(
  columns: ReadonlyArray<Column>,
): Schema.Codec<ReadonlyArray<Column>, ReadonlyArray<string>> {
  const known = Schema.Literals(columns);
  const isKnown = Schema.is(known);

  return Schema.Array(Schema.String).pipe(
    Schema.decodeTo(Schema.Array(known), {
      decode: SchemaGetter.transform((saved) => Array.dedupe(saved.filter(isKnown))),
      encode: SchemaGetter.passthrough(),
    }),
  );
}

function overviewView<const Column extends string>(columns: ReadonlyArray<Column>) {
  return Schema.Struct({
    sort: Schema.NullOr(
      Schema.Struct({
        by: Schema.Literals(["name", ...columns]),
        descending: Schema.Boolean,
      }),
    ),
    compact: Schema.Boolean,
    grouped: Schema.Boolean,
    hideEmptyGroups: Schema.Boolean,
    hiddenColumns: Schema.Array(Schema.Literals(columns)),
    columnOrder: columnOrder(columns).pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
  });
}

export type OverviewView<Column extends string> = ReturnType<typeof overviewView<Column>>["Type"];

const standardView = {
  sort: null,
  compact: false,
  grouped: true,
  hideEmptyGroups: false,
  hiddenColumns: [],
  columnOrder: [],
} as const;

const fleetColumns = [
  "status",
  "cpu",
  "memory",
  "disk",
  "network",
  "temperature",
  "uptime",
  "repositories",
  "cost",
] as const;

export const FleetColumn = Schema.Literals(fleetColumns);
export type FleetColumn = typeof FleetColumn.Type;

export const FleetView = overviewView(fleetColumns).mapFields((fields) => ({
  ...fields,
  showStats: Schema.Boolean.pipe(Schema.withDecodingDefaultKey(Effect.succeed(false))),
}));
export type FleetView = typeof FleetView.Type;

export const defaultFleetView: FleetView = {
  ...standardView,
  showStats: false,
  hideEmptyGroups: true,
  hiddenColumns: ["status"],
};

export const projectColumns = ["repositories", "machines", "services", "activity", "cost"] as const;
export type ProjectColumn = (typeof projectColumns)[number];
export const ProjectsView = overviewView(projectColumns);
export type ProjectsView = typeof ProjectsView.Type;

export const defaultProjectsView: ProjectsView = {
  ...standardView,
  sort: { by: "name", descending: false },
  compact: true,
  hiddenColumns: ["services"],
};

export const sessionColumns = [
  "project",
  "machine",
  "agent",
  "prompts",
  "active",
  "started",
  "duration",
  "working",
] as const;
export type SessionColumn = (typeof sessionColumns)[number];

export const SessionsView = Schema.Struct({
  order: SessionOrder.pipe(Schema.withDecodingDefaultKey(Effect.succeed("active" as const))),
  nested: Schema.Boolean.pipe(Schema.withDecodingDefaultKey(Effect.succeed(true))),
  compact: Schema.Boolean,
  hiddenColumns: Schema.Array(Schema.Literals(sessionColumns)),
  columnOrder: columnOrder(sessionColumns).pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
});
export type SessionsView = typeof SessionsView.Type;

export const defaultSessionsView: SessionsView = {
  order: "active",
  nested: true,
  compact: true,
  hiddenColumns: ["started", "agent"],
  columnOrder: [],
};

export const libraryColumns = [
  "project",
  "version",
  "machine",
  "files",
  "size",
  "created",
  "saved",
] as const;
export type LibraryColumn = (typeof libraryColumns)[number];

export const LibrarySectioning = Schema.Literals(["folder", "date", "none"]);
export type LibrarySectioning = typeof LibrarySectioning.Type;

export const LibraryView = Schema.Struct({
  layout: Schema.Literals(["list", "grid"]),
  smallTiles: Schema.Boolean.pipe(Schema.withDecodingDefaultKey(Effect.succeed(false))),
  sort: LibrarySort,
  sections: LibrarySectioning.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed("folder" as const)),
  ),
  sidebar: Schema.Boolean.pipe(Schema.withDecodingDefaultKey(Effect.succeed(false))),
  compact: Schema.Boolean,
  hiddenColumns: Schema.Array(Schema.Literals(libraryColumns)),
  folderHiddenColumns: Schema.optionalKey(Schema.Array(Schema.Literals(libraryColumns))),
  columnOrder: columnOrder(libraryColumns).pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
});
export type LibraryView = typeof LibraryView.Type;

export const defaultLibraryView: LibraryView = {
  layout: "list",
  smallTiles: false,
  sort: { by: "title", descending: false },
  sections: "folder",
  sidebar: false,
  compact: false,
  hiddenColumns: ["size", "machine", "files", "created"],
  columnOrder: [],
};

export const OpenLibraryProjects = Schema.Array(Schema.NullOr(ProjectId)).check(
  Schema.isMaxLength(2000),
);

export const usageColumns = [
  "input",
  "cacheRead",
  "cacheWrite",
  "output",
  "reasoning",
  "cacheHitRate",
  "cacheSaving",
] as const;
export type UsageColumn = (typeof usageColumns)[number];

export const UsageRange = Schema.Literals(["today", "week", "month", "quarter"]);
export type UsageRange = typeof UsageRange.Type;

const rangeDays = {
  today: 1,
  week: 7,
  month: 30,
  quarter: 90,
} satisfies Record<UsageRange, number>;

export function daysIn(range: UsageRange, today: string) {
  return { from: addDays(today, 1 - rangeDays[range]), to: today };
}

export const UsageMeasure = Schema.Literals(["cost", "tokens"]);
export type UsageMeasure = typeof UsageMeasure.Type;

export const UsageSort = Schema.Literals([
  "name",
  ...UsageMeasure.literals,
  "sessions",
  ...usageColumns,
]);
export type UsageSort = typeof UsageSort.Type;

export const UsageView = Schema.Struct({
  range: Schema.optionalKey(UsageRange),
  by: Schema.optionalKey(UsageGrouping),
  measure: Schema.optionalKey(UsageMeasure),
  sort: Schema.optionalKey(
    Schema.NullOr(Schema.Struct({ by: UsageSort, descending: Schema.Boolean })),
  ),
  columns: Schema.optionalKey(Schema.Array(Schema.Literals(usageColumns))),
  columnOrder: Schema.optionalKey(columnOrder(usageColumns)),
});
export type UsageView = typeof UsageView.Type;
export const defaultUsageView: UsageView = {};

export const chartedMetrics = ["cpu", "memory", "gpu", "network", "temperature"] as const;
export const ChartedMetric = Schema.Literals(chartedMetrics);
export type ChartedMetric = typeof ChartedMetric.Type;

export const MachineView = Schema.Struct({
  metric: Schema.optionalKey(ChartedMetric),
  range: Schema.optionalKey(ReadingRange),
});
export type MachineView = typeof MachineView.Type;
export const defaultMachineView: MachineView = {};

export const RepositoryView = Schema.Literals(["local-work", "pull-requests", "grid"]);
export const localWorkColumns = ["machine", "work", "session"] as const;
export type LocalWorkColumn = (typeof localWorkColumns)[number];

export const LocalWorkView = Schema.Struct({
  compact: Schema.Boolean,
  hiddenColumns: Schema.Array(Schema.Literals(localWorkColumns)),
  columnOrder: columnOrder(localWorkColumns),
});
export type LocalWorkView = typeof LocalWorkView.Type;

export const defaultLocalWorkView: LocalWorkView = {
  compact: false,
  hiddenColumns: [],
  columnOrder: [],
};

export const pullRequestColumns = [
  "status",
  "reviewers",
  "checks",
  "changes",
  "comments",
  "local",
  "updated",
  "author",
  "branch",
  "opened",
] as const;
export type PullRequestColumn = (typeof pullRequestColumns)[number];

export const PullRequestSortBy = Schema.Literals(["title", ...pullRequestColumns]);
export const PullRequestSort = Schema.Struct({ by: PullRequestSortBy, descending: Schema.Boolean });
export type PullRequestSort = typeof PullRequestSort.Type;

export const defaultPullRequestSort: PullRequestSort = { by: "updated", descending: true };

const pullRequestViewFields = {
  compact: Schema.Boolean,
  groupByRepo: Schema.Boolean,
  hiddenColumns: Schema.Array(Schema.Literals(pullRequestColumns)),
  columnOrder: columnOrder(pullRequestColumns),
  sort: PullRequestSort,
};

export const PullRequestsView = Schema.Struct({
  ...pullRequestViewFields,
  sort: Schema.optionalKey(PullRequestSort),
}).pipe(
  Schema.decodeTo(Schema.toType(Schema.Struct(pullRequestViewFields)), {
    decode: SchemaGetter.transform((view) => ({
      ...view,
      sort: view.sort ?? defaultPullRequestSort,
      hiddenColumns: view.sort
        ? view.hiddenColumns
        : Array.append(view.hiddenColumns, "comments" as const),
    })),
    encode: SchemaGetter.passthrough(),
  }),
);
export type PullRequestsView = typeof PullRequestsView.Type;

export const defaultPullRequestsView: PullRequestsView = {
  compact: true,
  groupByRepo: true,
  hiddenColumns: ["branch", "local", "comments"],
  columnOrder: [
    "author",
    "status",
    "reviewers",
    "checks",
    "branch",
    "changes",
    "comments",
    "local",
    "opened",
    "updated",
  ],
  sort: defaultPullRequestSort,
};

export const GridColumns = Schema.Struct({
  columnOrder: Schema.Array(MachineId),
  hiddenColumns: Schema.Array(MachineId),
});
export type GridColumns = typeof GridColumns.Type;
export const defaultGridColumns: GridColumns = { columnOrder: [], hiddenColumns: [] };

export const SkillsView = Schema.Struct({ compact: Schema.Boolean });
export type SkillsView = typeof SkillsView.Type;
export const defaultSkillsView: SkillsView = { compact: false };

const preferences = {
  gridColumns: GridColumns,
  repositoryView: RepositoryView,
  localWork: LocalWorkView,
  pullRequests: PullRequestsView,
  colorScheme: ColorScheme,
  blurPersonal: Schema.Boolean,
  fahrenheit: Schema.Boolean,
  fleet: FleetView,
  machine: MachineView,
  projects: ProjectsView,
  sessions: SessionsView,
  library: LibraryView,
  openLibraryProjects: OpenLibraryProjects,
  usage: UsageView,
  libraryScripts: Schema.Boolean,
  skills: SkillsView,
};

export const Preferences = Schema.Struct({
  ...preferences,
  fahrenheit: Schema.Boolean.pipe(Schema.withDecodingDefaultKey(Effect.succeed(false))),
  gridColumns: GridColumns.pipe(Schema.withDecodingDefaultKey(Effect.succeed(defaultGridColumns))),
  repositoryView: RepositoryView.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed("local-work" as const)),
  ),
  pullRequests: PullRequestsView.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(defaultPullRequestsView)),
  ),
  localWork: LocalWorkView.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(defaultLocalWorkView)),
  ),
  machine: MachineView.pipe(Schema.withDecodingDefaultKey(Effect.succeed(defaultMachineView))),
  sessions: SessionsView.pipe(Schema.withDecodingDefaultKey(Effect.succeed(defaultSessionsView))),
  library: LibraryView.pipe(Schema.withDecodingDefaultKey(Effect.succeed(defaultLibraryView))),
  openLibraryProjects: OpenLibraryProjects.pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
  usage: UsageView.pipe(Schema.withDecodingDefaultKey(Effect.succeed(defaultUsageView))),
  libraryScripts: Schema.Boolean.pipe(Schema.withDecodingDefaultKey(Effect.succeed(false))),
  skills: SkillsView.pipe(Schema.withDecodingDefaultKey(Effect.succeed(defaultSkillsView))),
});
export type Preferences = typeof Preferences.Type;

function viewPatch<const Fields extends Schema.Struct.Fields>(fields: Fields) {
  return Schema.Struct(Struct.map(fields, Schema.optionalKey));
}

const patches = {
  ...preferences,
  gridColumns: viewPatch(GridColumns.fields),
  localWork: viewPatch(LocalWorkView.fields),
  pullRequests: viewPatch(pullRequestViewFields),
  fleet: viewPatch({
    ...FleetView.fields,
    showStats: FleetView.fields.showStats.to,
    columnOrder: FleetView.fields.columnOrder.to,
  }),
  projects: viewPatch({ ...ProjectsView.fields, columnOrder: ProjectsView.fields.columnOrder.to }),
  sessions: viewPatch({
    ...SessionsView.fields,
    order: SessionsView.fields.order.to,
    nested: SessionsView.fields.nested.to,
    columnOrder: SessionsView.fields.columnOrder.to,
  }),
  library: viewPatch({
    ...LibraryView.fields,
    smallTiles: LibraryView.fields.smallTiles.to,
    sections: LibraryView.fields.sections.to,
    sidebar: LibraryView.fields.sidebar.to,
    columnOrder: LibraryView.fields.columnOrder.to,
    folderHiddenColumns: LibraryView.fields.folderHiddenColumns.schema,
  }),
};

export const PreferencesPatch = Schema.Struct(Struct.map(patches, Schema.optionalKey)).check(
  Schema.isMinProperties(1),
);
export type PreferencesPatch = typeof PreferencesPatch.Type;

export const defaultPreferences: Preferences = {
  gridColumns: defaultGridColumns,
  repositoryView: "local-work",
  localWork: defaultLocalWorkView,
  pullRequests: defaultPullRequestsView,
  colorScheme: "system",
  blurPersonal: false,
  fahrenheit: false,
  fleet: defaultFleetView,
  machine: defaultMachineView,
  projects: defaultProjectsView,
  sessions: defaultSessionsView,
  library: defaultLibraryView,
  openLibraryProjects: [],
  usage: defaultUsageView,
  libraryScripts: false,
  skills: defaultSkillsView,
};

function changeUsage(saved: UsageView, patch: UsageView): UsageView {
  const sortsByAmount = saved.sort?.by === "cost" || saved.sort?.by === "tokens";

  return {
    ...saved,
    ...(patch.measure !== undefined && sortsByAmount && { sort: null }),
    ...patch,
  };
}

export function changePreferences(saved: Preferences, patch: PreferencesPatch): Preferences {
  return {
    ...saved,
    ...patch,
    usage: changeUsage(saved.usage, patch.usage ?? {}),
    machine: { ...saved.machine, ...patch.machine },
    gridColumns: { ...saved.gridColumns, ...patch.gridColumns },
    localWork: { ...saved.localWork, ...patch.localWork },
    pullRequests: { ...saved.pullRequests, ...patch.pullRequests },
    fleet: { ...saved.fleet, ...patch.fleet },
    projects: { ...saved.projects, ...patch.projects },
    sessions: { ...saved.sessions, ...patch.sessions },
    library: { ...saved.library, ...patch.library },
  };
}
