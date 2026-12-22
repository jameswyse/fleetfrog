import { Effect } from "effect";
import { Command } from "effect/ui";

import { PreferencesPatch } from "@fleetfrog/protocol/domain/preferences";

import { save, SaveState } from "../settings/SaveState.ts";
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
