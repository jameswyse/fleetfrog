import { useSyncExternalStore } from "react";

import { requestHub } from "#/rpc/hubConnection.ts";
import { onSessionChange } from "#/rpc/session.ts";

import type { HubResult } from "#/rpc/hubConnection.ts";
import type { Preferences } from "@fleetfrog/protocol/domain/preferences";

const colorSchemeKey = "fleetfrog.colorScheme";
const slowKey = "fleetfrog.slowProjectUpdates";
const blurPersonalKey = "fleetfrog.blurPersonal";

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

function loadCopy(): Preferences {
  const colorScheme = readItem(colorSchemeKey);

  return {
    colorScheme: colorScheme === "light" || colorScheme === "dark" ? colorScheme : "system",
    slowProjectUpdates: readItem(slowKey) === "on",
    blurPersonal: readItem(blurPersonalKey) === "on",
  } satisfies Preferences;
}

function saveCopy({ colorScheme, blurPersonal, slowProjectUpdates }: Preferences) {
  writeItem(slowKey, slowProjectUpdates ? "on" : null);
  writeItem(colorSchemeKey, colorScheme === "system" ? null : colorScheme);
  writeItem(blurPersonalKey, blurPersonal ? "on" : null);
}

function apply({ colorScheme, blurPersonal }: Preferences) {
  const root = document.documentElement;

  if (colorScheme === "system") {
    root.removeAttribute("data-color-scheme");
  } else {
    root.dataset.colorScheme = colorScheme;
  }

  root.toggleAttribute("data-blur-personal", blurPersonal);
}

let saved = loadCopy();
let preferences = saved;
const listeners = new Set<() => void>();

function show(next: Preferences) {
  if (
    next.colorScheme === preferences.colorScheme &&
    next.blurPersonal === preferences.blurPersonal &&
    next.slowProjectUpdates === preferences.slowProjectUpdates
  ) {
    return;
  }

  preferences = next;
  apply(next);

  for (const listener of listeners) {
    listener();
  }
}

function subscribe(listener: () => void) {
  listeners.add(listener);

  return () => listeners.delete(listener);
}

export function startPreferences(): void {
  let previous: Preferences | undefined;
  onSessionChange((state) => {
    if (
      state._tag === "Known" &&
      state.session._tag !== "SignedOut" &&
      previous !== state.session.preferences
    ) {
      previous = state.session.preferences;
      saved = state.session.preferences;
      saveCopy(saved);
      show(saved);
    }
  });

  window.addEventListener("storage", (event) => {
    if (
      event.key === null ||
      event.key === colorSchemeKey ||
      event.key === blurPersonalKey ||
      event.key === slowKey
    ) {
      saved = loadCopy();
      show(saved);
    }
  });
}

export function shouldRefreshSlowly() {
  return preferences.slowProjectUpdates === true;
}

export function usePreferences(): Preferences {
  return useSyncExternalStore(subscribe, () => preferences);
}

export async function changePreferences(change: Partial<Preferences>): Promise<HubResult<void>> {
  const next = { ...preferences, ...change };

  show(next);

  const result = await requestHub((client) => client.SetPreferences({ preferences: next }));

  if (result._tag === "Success") {
    saved = next;
    saveCopy(saved);
  } else if (preferences === next) {
    show(saved);
  }

  return result;
}
