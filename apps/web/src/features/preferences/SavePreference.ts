import { Effect } from "effect";
import { Command } from "effect/ui";

import { save, SaveState } from "#/ui/SaveState.ts";
import { PreferencesPatch } from "@fleetfrog/protocol/domain/preferences";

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
