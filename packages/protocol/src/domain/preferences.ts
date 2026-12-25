import { Effect, Schema, Struct } from "effect";

import { LibrarySort } from "../library/libraryItem.ts";
import { ProjectId, SessionOrder } from "./history.ts";

export const ColorScheme = Schema.Literals(["system", "light", "dark"]);
export type ColorScheme = typeof ColorScheme.Type;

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
  });
}

export type OverviewView<Column extends string> = ReturnType<typeof overviewView<Column>>["Type"];

const standardView = {
  sort: null,
  compact: false,
  grouped: true,
  hideEmptyGroups: false,
  hiddenColumns: [],
} as const;

const fleetColumns = [
  "status",
  "cpu",
  "memory",
  "disk",
  "network",
  "temperature",
  "repositories",
  "cost",
] as const;

export const FleetColumn = Schema.Literals(fleetColumns);
export type FleetColumn = typeof FleetColumn.Type;
export const FleetView = overviewView(fleetColumns);
export type FleetView = typeof FleetView.Type;

export const defaultFleetView: FleetView = {
  ...standardView,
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
});
export type SessionsView = typeof SessionsView.Type;

export const defaultSessionsView: SessionsView = {
  order: "active",
  nested: true,
  compact: true,
  hiddenColumns: ["started", "agent"],
};

export const libraryColumns = ["project", "version", "machine", "files", "size", "saved"] as const;
export type LibraryColumn = (typeof libraryColumns)[number];

export const LibrarySectioning = Schema.Literals(["folder", "date", "none"]);
export type LibrarySectioning = typeof LibrarySectioning.Type;

export const LibraryView = Schema.Struct({
  layout: Schema.Literals(["list", "grid"]),
  sort: LibrarySort,
  sections: LibrarySectioning.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed("folder" as const)),
  ),
  sidebar: Schema.Boolean.pipe(Schema.withDecodingDefaultKey(Effect.succeed(false))),
  compact: Schema.Boolean,
  hiddenColumns: Schema.Array(Schema.Literals(libraryColumns)),
});
export type LibraryView = typeof LibraryView.Type;

export const defaultLibraryView: LibraryView = {
  layout: "grid",
  sort: { by: "saved", descending: true },
  sections: "folder",
  sidebar: false,
  compact: true,
  hiddenColumns: ["size"],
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
  "cacheSaving",
] as const;
export type UsageColumn = (typeof usageColumns)[number];

export const UsageView = Schema.Struct({
  columns: Schema.optionalKey(Schema.Array(Schema.Literals(usageColumns))),
});
export type UsageView = typeof UsageView.Type;
export const defaultUsageView: UsageView = {};

const preferences = {
  colorScheme: ColorScheme,
  blurPersonal: Schema.Boolean,
  fleet: FleetView,
  projects: ProjectsView,
  sessions: SessionsView,
  library: LibraryView,
  openLibraryProjects: OpenLibraryProjects,
  usage: UsageView,
  libraryScripts: Schema.Boolean,
};

export const Preferences = Schema.Struct({
  ...preferences,
  sessions: SessionsView.pipe(Schema.withDecodingDefaultKey(Effect.succeed(defaultSessionsView))),
  library: LibraryView.pipe(Schema.withDecodingDefaultKey(Effect.succeed(defaultLibraryView))),
  openLibraryProjects: OpenLibraryProjects.pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
  usage: UsageView.pipe(Schema.withDecodingDefaultKey(Effect.succeed(defaultUsageView))),
  libraryScripts: Schema.Boolean.pipe(Schema.withDecodingDefaultKey(Effect.succeed(false))),
});
export type Preferences = typeof Preferences.Type;

export const PreferencesPatch = Schema.Struct(Struct.map(preferences, Schema.optionalKey)).check(
  Schema.isMinProperties(1),
);
export type PreferencesPatch = typeof PreferencesPatch.Type;

export const defaultPreferences: Preferences = {
  colorScheme: "system",
  blurPersonal: false,
  fleet: defaultFleetView,
  projects: defaultProjectsView,
  sessions: defaultSessionsView,
  library: defaultLibraryView,
  openLibraryProjects: [],
  usage: defaultUsageView,
  libraryScripts: false,
};
