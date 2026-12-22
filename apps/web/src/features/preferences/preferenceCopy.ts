import { Option, Schema } from "effect";

import {
  defaultFleetView,
  defaultProjectsView,
  defaultSessionsView,
  defaultUsageView,
  FleetView,
  ProjectsView,
  SessionsView,
  UsageView,
} from "@fleetfrog/protocol/domain/preferences";

import type { Preferences } from "@fleetfrog/protocol/domain/preferences";

const colorSchemeKey = "fleetfrog.colorScheme";
const retiredSlowProjectUpdatesKey = "fleetfrog.slowProjectUpdates";
const blurPersonalKey = "fleetfrog.blurPersonal";
const fleetViewKey = "fleetfrog.fleetView";
const projectsViewKey = "fleetfrog.projectsView";
const sessionsViewKey = "fleetfrog.sessionsView";
const usageViewKey = "fleetfrog.usageView";
const FleetViewJson = Schema.fromJsonString(FleetView);
const ProjectsViewJson = Schema.fromJsonString(ProjectsView);
const SessionsViewJson = Schema.fromJsonString(SessionsView);
const UsageViewJson = Schema.fromJsonString(UsageView);
const decodeFleetView = Schema.decodeUnknownOption(FleetViewJson);
const decodeProjectsView = Schema.decodeUnknownOption(ProjectsViewJson);
const decodeSessionsView = Schema.decodeUnknownOption(SessionsViewJson);
const decodeUsageView = Schema.decodeUnknownOption(UsageViewJson);
const encodeFleetView = Schema.encodeSync(FleetViewJson);
const encodeProjectsView = Schema.encodeSync(ProjectsViewJson);
const encodeSessionsView = Schema.encodeSync(SessionsViewJson);
const encodeUsageView = Schema.encodeSync(UsageViewJson);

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
    // oxlint-disable-next-line eslint/no-empty -- The hub keeps the preferences, so the next page load applies them once it answers.
  } catch {}
}

export function loadCopy(): Preferences {
  writeItem(retiredSlowProjectUpdatesKey, null);

  const colorScheme = readItem(colorSchemeKey);

  return {
    colorScheme: colorScheme === "light" || colorScheme === "dark" ? colorScheme : "system",
    blurPersonal: readItem(blurPersonalKey) === "on",
    fleet: Option.getOrElse(decodeFleetView(readItem(fleetViewKey)), () => defaultFleetView),
    projects: Option.getOrElse(
      decodeProjectsView(readItem(projectsViewKey)),
      () => defaultProjectsView,
    ),
    sessions: Option.getOrElse(
      decodeSessionsView(readItem(sessionsViewKey)),
      () => defaultSessionsView,
    ),
    usage: Option.getOrElse(decodeUsageView(readItem(usageViewKey)), () => defaultUsageView),
  } satisfies Preferences;
}

export function saveCopy(preferences: Preferences) {
  const { colorScheme, blurPersonal, fleet, projects, sessions, usage } = preferences;

  writeItem(colorSchemeKey, colorScheme === "system" ? null : colorScheme);
  writeItem(blurPersonalKey, blurPersonal ? "on" : null);
  writeItem(fleetViewKey, encodeFleetView(fleet));
  writeItem(projectsViewKey, encodeProjectsView(projects));
  writeItem(sessionsViewKey, encodeSessionsView(sessions));
  writeItem(usageViewKey, encodeUsageView(usage));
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
      fleetViewKey,
      projectsViewKey,
      sessionsViewKey,
      usageViewKey,
    ].includes(key)
  );
}
