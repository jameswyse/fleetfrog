import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { Switch } from "#/ui/TextField.ts";
import { PreferencesPatch } from "@fleetfrog/protocol/domain/preferences";

import { SaveStatus, SaveState } from "../settings/SaveState.ts";
import { SettingsSection, SettingsRow } from "../settings/SettingsSection.ts";
import { CurrentPreferences } from "./PreferencesService.ts";
import { SavePreference } from "./SavePreference.ts";
import { ThemePicker } from "./ThemePicker.ts";

const Message = UiSchema.TaggedEnum({
  ChangedPreference: { patch: PreferencesPatch },
  FinishedSave: { state: SaveState },
});

export const PreferenceSettings = Html.component({
  name: "PreferenceSettings",
  props: Schema.Struct({ title: Schema.String }),
  model: SaveState,
  message: Message,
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
      const change = (patch: PreferencesPatch) => Message.ChangedPreference({ patch });

      return SettingsSection(h, {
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
      });
    },
  })
  .pipe(Component.provide(SavePreference.layer));
