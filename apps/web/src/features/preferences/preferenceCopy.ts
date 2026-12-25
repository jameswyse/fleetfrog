import { Option, Schema } from "effect";

import {
  defaultFleetView,
  defaultLibraryView,
  defaultProjectsView,
  defaultSessionsView,
  defaultUsageView,
  FleetView,
  LibraryView,
  ProjectsView,
  SessionsView,
  UsageView,
} from "@fleetfrog/protocol/domain/preferences";

import type { Preferences } from "@fleetfrog/protocol/domain/preferences";

const colorSchemeKey = "fleetfrog.colorScheme";
const retiredSlowProjectUpdatesKey = "fleetfrog.slowProjectUpdates";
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
    // oxlint-disable-next-line eslint/no-empty -- The hub keeps the preferences, so the next page load applies them once it answers.
  } catch {}
}

function viewCopy<View>(key: string, view: Schema.Codec<View, unknown>, defaultView: View) {
  const json = Schema.fromJsonString(view);
  const decode = Schema.decodeUnknownOption(json);
  const encode = Schema.encodeSync(json);

  return {
    key,
    load: () => Option.getOrElse(decode(readItem(key)), () => defaultView),
    save: (value: View) => writeItem(key, encode(value)),
  };
}

const fleetCopy = viewCopy("fleetfrog.fleetView", FleetView, defaultFleetView);
const projectsCopy = viewCopy("fleetfrog.projectsView", ProjectsView, defaultProjectsView);
const sessionsCopy = viewCopy("fleetfrog.sessionsView", SessionsView, defaultSessionsView);
const libraryCopy = viewCopy("fleetfrog.libraryView", LibraryView, defaultLibraryView);
const usageCopy = viewCopy("fleetfrog.usageView", UsageView, defaultUsageView);

export function loadCopy(): Preferences {
  writeItem(retiredSlowProjectUpdatesKey, null);

  const colorScheme = readItem(colorSchemeKey);

  return {
    colorScheme: colorScheme === "light" || colorScheme === "dark" ? colorScheme : "system",
    blurPersonal: readItem(blurPersonalKey) === "on",
    fleet: fleetCopy.load(),
    projects: projectsCopy.load(),
    sessions: sessionsCopy.load(),
    library: libraryCopy.load(),
    usage: usageCopy.load(),
    libraryScripts: readItem(libraryScriptsKey) === "on",
  } satisfies Preferences;
}

export function saveCopy(preferences: Preferences) {
  const { colorScheme, blurPersonal, fleet, projects, sessions, library, usage, libraryScripts } =
    preferences;

  writeItem(colorSchemeKey, colorScheme === "system" ? null : colorScheme);
  writeItem(blurPersonalKey, blurPersonal ? "on" : null);
  fleetCopy.save(fleet);
  projectsCopy.save(projects);
  sessionsCopy.save(sessions);
  libraryCopy.save(library);
  usageCopy.save(usage);
  writeItem(libraryScriptsKey, libraryScripts ? "on" : null);
}

function colorStatusBar(colorScheme: Preferences["colorScheme"]) {
  for (const meta of document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')) {
    const { scheme } = meta.dataset;

    meta.media =
      colorScheme === "system"
        ? `(prefers-color-scheme: ${scheme})`
        : scheme === colorScheme
          ? "all"
          : "not all";
  }
}

export function apply({ colorScheme, blurPersonal }: Preferences) {
  const root = document.documentElement;

  if (colorScheme === "system") {
    root.removeAttribute("data-color-scheme");
  } else {
    root.dataset.colorScheme = colorScheme;
  }

  colorStatusBar(colorScheme);
  root.toggleAttribute("data-blur-personal", blurPersonal);
}

export function preferenceKey(key: string | null) {
  return (
    key === null ||
    [
      colorSchemeKey,
      blurPersonalKey,
      fleetCopy.key,
      projectsCopy.key,
      sessionsCopy.key,
      libraryCopy.key,
      usageCopy.key,
      libraryScriptsKey,
    ].includes(key)
  );
}
