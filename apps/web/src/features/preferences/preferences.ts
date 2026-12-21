import { useSyncExternalStore } from "react";

import { requestHub } from "#/rpc/hubConnection.ts";
import { onSessionChange } from "#/rpc/session.ts";

import { loadCopy, saveCopy, apply, preferenceKey } from "./preferenceCopy.ts";

import type { HubResult } from "#/rpc/hubConnection.ts";
import type { Preferences } from "@fleetfrog/protocol/domain/preferences";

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
    if (preferenceKey(event.key)) {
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
