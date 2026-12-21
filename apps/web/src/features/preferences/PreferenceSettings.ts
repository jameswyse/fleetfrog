import { Effect, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { AppRoute } from "#/app/routes.ts";
import { Switch } from "#/ui/TextField.ts";
import { ColorScheme } from "@fleetfrog/protocol/domain/preferences";

import { SettingsSection, SettingsRow } from "../settings/SettingsSection.ts";
import { save, SaveStatus, SaveState } from "../settings/useAutoSave.ts";
import { CurrentPreferences, PreferencesService } from "./PreferencesService.ts";
import { ThemePicker } from "./ThemePicker.ts";

const Patch = Schema.Union([
  Schema.Struct({ colorScheme: ColorScheme }),
  Schema.Struct({ blurPersonal: Schema.Boolean }),
]);

const Message = UiSchema.TaggedEnum({
  ChangedPreference: { patch: Patch },
  FinishedSave: { state: SaveState },
});

class SavePreference extends Command.Service<SavePreference>()("web/SavePreference", {
  args: { patch: Patch },
  mode: "queue",
  success: SaveState,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      PreferencesService,
      (prefs) =>
        ({ patch }) =>
          save(prefs.change(patch)),
    ),
  );
}

export const PreferenceSettings = Html.component({
  name: "PreferenceSettings",
  props: Schema.Struct({ title: Schema.String, projects: Schema.Boolean }),
  model: SaveState,
  message: Message,
  restore: false,
  queries: { preferences: { query: CurrentPreferences, args: () => ({}) } },
})
  .make({
    init: () => SaveState.Idle(),
    update: {
      ChangedPreference: ($, { patch }) =>
        $.set(SaveState.Saving()).run(
          Command.map(SavePreference.make({ patch }), (state) => Message.FinishedSave({ state })),
        ),
      FinishedSave: (_, { state }) => state,
    },
    view: (h, state) => {
      const prefs = h.queries.preferences;

      if (!AsyncResult.isSuccess(prefs)) {
        return h.div();
      }

      const { colorScheme, blurPersonal } = prefs.value;
      const change = (patch: typeof Patch.Type) => Message.ChangedPreference({ patch });

      return h.div.class("space-y-8").children(
        SettingsSection(h, {
          title: h.props.title,
          status: SaveStatus(h, { state }),
          children: [
            SettingsRow(h, {
              title: h.span.attr("id", "account-theme").children("Theme"),
              control: ThemePicker(h, {
                colorScheme,
                labelledBy: "account-theme",
                onPick: (value) => change({ colorScheme: value }),
                className: "w-64 max-w-full",
              }),
            }),
            SettingsRow(h, {
              title: "Blur emails and usernames",
              description:
                "For sharing your screen. Email addresses, and usernames from services such as GitHub, stay blurred until you point at them.",
              htmlFor: "blur",
              control: Switch(h, {
                id: "blur",
                descriptionId: "blur-description",
                label: "Blur emails and usernames",
                checked: blurPersonal,
                onToggle: (on) => change({ blurPersonal: on }),
              }),
            }),
          ],
        }),
        h.props.projects &&
          SettingsSection(h, {
            title: "Projects",
            children: [
              SettingsRow(h, {
                title: "Project groups",
                description: "Organise your projects across devices.",
                control: h.a
                  .attr("href", AppRoute.Groups.href())
                  .class("font-medium text-accent-text hover:underline")
                  .children("Manage groups"),
              }),
            ],
          }),
      );
    },
  })
  .pipe(Component.provide(SavePreference.layer));
