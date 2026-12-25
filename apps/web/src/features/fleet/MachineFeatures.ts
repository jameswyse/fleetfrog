import { Schema } from "effect";
import { Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { finishSaving, SaveState, SaveStatus } from "#/ui/SaveState.ts";
import { SettingsRow, SettingsSection } from "#/ui/SettingsSection.ts";
import { Switch } from "#/ui/TextField.ts";
import { Fleet, Machine } from "@fleetfrog/protocol/domain/fleet";
import { MachineFeature } from "@fleetfrog/protocol/domain/machineFeature";

import { ArchiveFolderField } from "./ArchiveFolderField.ts";
import { featureLabels } from "./featureLabels.ts";
import { RepositoryFolders } from "./RepositoryFolders.ts";
import { SaveMachine } from "./SaveMachine.ts";

const LatestSave = Schema.Struct({
  field: Schema.Literals(["repositories", "roots", "archive", "sessions"]),
  state: SaveState,
});

const Message = UiSchema.TaggedEnum({
  Switched: { feature: MachineFeature, enabled: Schema.Boolean },
  FinishedSwitch: { feature: MachineFeature, state: SaveState },
  ChangedSave: LatestSave.fields,
});

const latestSave = (latest: typeof LatestSave.Type, save: typeof LatestSave.Type) =>
  save.state._tag === "Saved" && save.field !== latest.field ? latest : save;

export const MachineFeatures = Html.component({
  name: "MachineFeatures",
  props: Schema.Struct({ machine: Machine, fleet: Fleet, receivedAt: Schema.DateTimeUtc }),
  model: Schema.Struct({ latest: LatestSave, saving: Schema.Array(MachineFeature) }),
  message: Message,
})
  .make({
    init: () => ({ latest: { field: "repositories", state: SaveState.Idle() }, saving: [] }),
    update: {
      Switched: ($, { feature, enabled }) =>
        $.model.saving.includes(feature)
          ? $.model
          : $.set({
              latest: { field: feature, state: SaveState.Saving() },
              saving: [...$.model.saving, feature],
            }).run(
              SaveMachine.make({
                machineId: $.props.machine.id,
                change: { _tag: "Feature", feature, enabled },
              }).pipe(finishSaving(({ state }) => Message.FinishedSwitch({ feature, state }))),
            ),
      FinishedSwitch: ($, { feature, state }) =>
        $.set({
          latest: latestSave($.model.latest, { field: feature, state }),
          saving: $.model.saving.filter((other) => other !== feature),
        }),
      ChangedSave: ($, save) => $.evolve({ latest: latestSave($.model.latest, save) }),
    },
    view: (h, { latest }) => {
      const { machine, fleet, receivedAt } = h.props;
      const { id: machineId, features } = machine;
      const repositoriesId = "repositories-" + machineId;
      const archiveId = "archive-" + machineId;
      const sessionsId = "sessions-" + machineId;

      const repositoryPaths = fleet.repositories
        .map(({ checkouts }) =>
          checkouts.flatMap((entry) =>
            entry.machineId === machineId ? [entry.checkout.path] : [],
          ),
        )
        .filter((paths) => paths.length > 0);

      return SettingsSection(h, {
        title: "Features",
        status: SaveStatus(h, { state: latest.state }),
        children: [
          SettingsRow(h, {
            title: featureLabels.repositories,
            description:
              "Turning this off hides them, and their deleted branches and stashes in Trash. Nothing is deleted.",
            htmlFor: repositoriesId,
            control: Switch(h, {
              id: repositoriesId,
              label: featureLabels.repositories,
              checked: features.repositories,
              descriptionId: repositoriesId + "-description",
              onToggle: (enabled) => Message.Switched({ feature: "repositories", enabled }),
            }),
          }),
          features.repositories &&
            SettingsRow(h, {
              title: "Repository folders",
              description: "Searched up to 5 levels deep.",
              children: [
                RepositoryFolders(h, {
                  key: "roots",
                  props: { machine, repositoryPaths, receivedAt },
                  onEmit: (state) => Message.ChangedSave({ field: "roots", state }),
                }),
              ],
            }),
          features.repositories &&
            SettingsRow(h, {
              title: "Archive folder",
              description: "Leave blank to turn off archiving.",
              htmlFor: archiveId,
              children: [
                ArchiveFolderField(h, {
                  key: "archive",
                  props: { machine, id: archiveId, receivedAt },
                  onEmit: (state) => Message.ChangedSave({ field: "archive", state }),
                }),
              ],
            }),
          SettingsRow(h, {
            title: featureLabels.sessions,
            description:
              "Includes cost, usage and plan limits. Turning this off keeps sessions already collected.",
            htmlFor: sessionsId,
            control: Switch(h, {
              id: sessionsId,
              label: featureLabels.sessions,
              checked: features.sessions,
              descriptionId: sessionsId + "-description",
              onToggle: (enabled) => Message.Switched({ feature: "sessions", enabled }),
            }),
          }),
        ],
      });
    },
  })
  .pipe(Component.provide(SaveMachine.layer));
