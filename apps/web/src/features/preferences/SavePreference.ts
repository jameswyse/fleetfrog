import { Effect, Equal, Struct } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command } from "effect/ui";

import { save, SaveState } from "#/ui/SaveState.ts";
import {
  defaultPreferences,
  PreferencesPatch,
  usageColumns,
  type Preferences,
} from "@fleetfrog/protocol/domain/preferences";

import { PreferencesService } from "./PreferencesService.ts";

export class SavePreference extends Command.Service<SavePreference>()("web/SavePreference", {
  args: { patch: PreferencesPatch },
  success: SaveState,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      PreferencesService,
      (preferences) =>
        ({ patch }) =>
          save(preferences.change(patch)),
    ),
  );
}

type View =
  | "fleet"
  | "projects"
  | "sessions"
  | "library"
  | "gridColumns"
  | "localWork"
  | "pullRequests"
  | "usage"
  | "skills";

export function saveView<K extends View>(
  preferences: AsyncResult.AsyncResult<Preferences, unknown>,
  key: K,
  view: Preferences[K],
) {
  const saved = AsyncResult.getOrElse(preferences, () => defaultPreferences);

  const current = {
    ...saved,
    usage: { columns: usageColumns, columnOrder: [], ...saved.usage },
  }[key];

  const changes: Partial<Preferences[K]> = {};

  for (const field of Struct.keys(view)) {
    if (!Equal.equals(current[field], view[field])) {
      changes[field] = view[field];
    }
  }

  return SavePreference.make({ patch: { [key]: changes } });
}
