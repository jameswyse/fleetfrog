import { Option, Schema } from "effect";

import {
  defaultFleetView,
  GridColumns,
  defaultGridColumns,
  defaultLocalWorkView,
  LocalWorkView,
  PullRequestsView,
  defaultPullRequestsView,
  RepositoryView,
  defaultLibraryView,
  defaultSkillsView,
  defaultMachineView,
  defaultProjectsView,
  defaultSessionsView,
  defaultUsageView,
  FleetView,
  LibraryView,
  SkillsView,
  MachineView,
  OpenLibraryProjects,
  ProjectsView,
  SessionsView,
  UsageView,
} from "@fleetfrog/protocol/domain/preferences";

import type { Preferences } from "@fleetfrog/protocol/domain/preferences";

const colorSchemeKey = "fleetfrog.colorScheme";
const retiredSlowProjectUpdatesKey = "fleetfrog.slowProjectUpdates";
const fahrenheitKey = "fleetfrog.fahrenheit";
const blurPersonalKey = "fleetfrog.blurPersonal";
const libraryScriptsKey = "fleetfrog.libraryScripts";

function readItem(key: string) {
  try {
    return localStorage.getItem(key);
    // oxlint-disable-next-line wyse/no-swallowed-errors -- Browsers that block site data throw on any use of storage.
  } catch {
    return null;
  }
}

function writeItem(key: string, value: string | null) {
  try {
    if (value === null) {
      localStorage.removeItem(key);
    } else {
      localStorage.setItem(key, value);
    }
    // oxlint-disable-next-line eslint/no-empty -- Browsers can block site data. The current page still applies the change.
  } catch {}
}

export function viewCopy<View>(key: string, view: Schema.Codec<View, unknown>, defaultView: View) {
  const json = Schema.fromJsonString(view);
  const decode = Schema.decodeUnknownOption(json);
  const encode = Schema.encodeSync(json);

  return {
    key,
    load: () => Option.getOrElse(decode(readItem(key)), () => defaultView),
    save: (value: View) => writeItem(key, encode(value)),
  };
}

const repositoryCopy = viewCopy("fleetfrog.repositoryView", RepositoryView, "local-work");
const gridCopy = viewCopy("fleetfrog.gridColumns", GridColumns, defaultGridColumns);
const pullsCopy = viewCopy("fleetfrog.pullRequests", PullRequestsView, defaultPullRequestsView);
const workCopy = viewCopy("fleetfrog.localWork", LocalWorkView, defaultLocalWorkView);
const fleetCopy = viewCopy("fleetfrog.fleetView", FleetView, defaultFleetView);
const machineCopy = viewCopy("fleetfrog.machineView", MachineView, defaultMachineView);
const projectsCopy = viewCopy("fleetfrog.projectsView", ProjectsView, defaultProjectsView);
const sessionsCopy = viewCopy("fleetfrog.sessionsView", SessionsView, defaultSessionsView);
const libraryCopy = viewCopy("fleetfrog.libraryView", LibraryView, defaultLibraryView);
const skillsCopy = viewCopy("fleetfrog.skillsView", SkillsView, defaultSkillsView);
const openProjectsCopy = viewCopy("fleetfrog.openLibraryProjects", OpenLibraryProjects, []);

const usageCopy = viewCopy("fleetfrog.usageView", UsageView, defaultUsageView);

export function loadCopy(): Preferences {
  writeItem(retiredSlowProjectUpdatesKey, null);

  const colorScheme = readItem(colorSchemeKey);

  return {
    colorScheme: colorScheme === "light" || colorScheme === "dark" ? colorScheme : "system",
    fahrenheit: readItem(fahrenheitKey) === "on",
    blurPersonal: readItem(blurPersonalKey) === "on",
    fleet: fleetCopy.load(),
    repositoryView: repositoryCopy.load(),
    gridColumns: gridCopy.load(),
    localWork: workCopy.load(),
    pullRequests: pullsCopy.load(),
    machine: machineCopy.load(),
    projects: projectsCopy.load(),
    sessions: sessionsCopy.load(),
    library: libraryCopy.load(),
    skills: skillsCopy.load(),
    openLibraryProjects: openProjectsCopy.load(),
    usage: usageCopy.load(),
    libraryScripts: readItem(libraryScriptsKey) === "on",
  } satisfies Preferences;
}

export function saveCopy(preferences: Preferences) {
  const { colorScheme, blurPersonal, fleet, projects, sessions, library, usage, libraryScripts } =
    preferences;

  writeItem(colorSchemeKey, colorScheme === "system" ? null : colorScheme);
  writeItem(fahrenheitKey, preferences.fahrenheit ? "on" : null);
  writeItem(blurPersonalKey, blurPersonal ? "on" : null);
  fleetCopy.save(fleet);
  repositoryCopy.save(preferences.repositoryView);
  gridCopy.save(preferences.gridColumns);
  workCopy.save(preferences.localWork);
  pullsCopy.save(preferences.pullRequests);
  machineCopy.save(preferences.machine);
  projectsCopy.save(projects);
  sessionsCopy.save(sessions);
  libraryCopy.save(library);
  skillsCopy.save(preferences.skills);
  openProjectsCopy.save(preferences.openLibraryProjects);
  usageCopy.save(usage);
  writeItem(libraryScriptsKey, libraryScripts ? "on" : null);
}

export function apply({ colorScheme, blurPersonal }: Preferences) {
  const root = document.documentElement;

  if (colorScheme === "system") {
    root.removeAttribute("data-color-scheme");
  } else {
    root.dataset.colorScheme = colorScheme;
  }

  root.toggleAttribute("data-blur-personal", blurPersonal);
}

export function preferenceKey(key: string | null) {
  return (
    key === null ||
    [
      colorSchemeKey,
      blurPersonalKey,
      fahrenheitKey,
      fleetCopy.key,
      repositoryCopy.key,
      gridCopy.key,
      workCopy.key,
      pullsCopy.key,
      machineCopy.key,
      projectsCopy.key,
      sessionsCopy.key,
      libraryCopy.key,
      skillsCopy.key,
      openProjectsCopy.key,
      usageCopy.key,
      libraryScriptsKey,
    ].includes(key)
  );
}
