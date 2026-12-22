import { Effect, Schema } from "effect";
import { Command } from "effect/ui";

import {
  ColorScheme,
  FleetView,
  ProjectsView,
  SessionsView,
  UsageView,
} from "@fleetfrog/protocol/domain/preferences";

import { save, SaveState } from "../settings/SaveState.ts";
import { PreferencesService } from "./PreferencesService.ts";

export const PreferencePatch = Schema.Union([
  Schema.Struct({ colorScheme: ColorScheme }),
  Schema.Struct({ blurPersonal: Schema.Boolean }),
  Schema.Struct({ fleet: FleetView }),
  Schema.Struct({ projects: ProjectsView }),
  Schema.Struct({ sessions: SessionsView }),
  Schema.Struct({ usage: UsageView }),
]);
export type PreferencePatch = typeof PreferencePatch.Type;

export class SavePreference extends Command.Service<SavePreference>()("web/SavePreference", {
  args: { patch: PreferencePatch },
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
