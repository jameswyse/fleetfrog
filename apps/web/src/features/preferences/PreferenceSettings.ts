import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { SaveStatus, SaveState } from "#/ui/SaveState.ts";
import { SettingsSection, SettingsRow } from "#/ui/SettingsSection.ts";
import { Switch } from "#/ui/TextField.ts";
import { PreferencesPatch } from "@fleetfrog/protocol/domain/preferences";

import { CurrentPreferences } from "./PreferencesService.ts";
import { SavePreference } from "./SavePreference.ts";
import { ThemePicker } from "./ThemePicker.ts";

const Message = UiSchema.TaggedEnum({
  ChangedPreference: { patch: PreferencesPatch },
  FinishedSave: { state: SaveState },
});

export const PreferenceSettings = Html.component({
  name: "PreferenceSettings",
  props: Schema.Struct({ title: Schema.String, hasLibrary: Schema.Boolean }),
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

      const { colorScheme, fahrenheit, blurPersonal, libraryScripts } = prefs.value;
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
            title: "Show temperatures in Fahrenheit",
            htmlFor: "fahrenheit",
            control: Switch(h, {
              id: "fahrenheit",
              label: "Show temperatures in Fahrenheit",
              checked: fahrenheit,
              onToggle: (on) => change({ fahrenheit: on }),
            }),
          }),
          SettingsRow(h, {
            title: "Blur emails and usernames",
            description: "Point at one to reveal it.",
            htmlFor: "blur",
            control: Switch(h, {
              id: "blur",
              descriptionId: "blur-description",
              label: "Blur emails and usernames",
              checked: blurPersonal,
              onToggle: (on) => change({ blurPersonal: on }),
            }),
          }),
          h.props.hasLibrary &&
            SettingsRow(h, {
              title: "Run scripts in Library pages",
              description:
                "Some charts and buttons need them. A page that runs scripts can send its files and what you tick or type to other sites.",
              htmlFor: "library-scripts",
              control: Switch(h, {
                id: "library-scripts",
                descriptionId: "library-scripts-description",
                label: "Run scripts in Library pages",
                checked: libraryScripts,
                onToggle: (on) => change({ libraryScripts: on }),
              }),
            }),
        ],
      });
    },
  })
  .pipe(Component.provide(SavePreference.layer));
