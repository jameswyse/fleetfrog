import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { SaveState, SaveStatus } from "#/ui/SaveState.ts";
import { SettingsRow, SettingsSection } from "#/ui/SettingsSection.ts";
import { Fleet, Machine } from "@fleetfrog/protocol/domain/fleet";

import { ArchiveFolderField } from "./ArchiveFolderField.ts";
import { featureLabels } from "./featureLabels.ts";
import { FeatureSwitch } from "./FeatureSwitch.ts";
import { RepositoryFolders } from "./RepositoryFolders.ts";
import { saveSummary } from "./saveSummary.ts";

const Saves = Schema.Struct({
  repositories: SaveState,
  roots: SaveState,
  archive: SaveState,
  sessions: SaveState,
});

const Message = UiSchema.TaggedEnum({
  ChangedSave: {
    field: Schema.Literals(["repositories", "roots", "archive", "sessions"]),
    state: SaveState,
  },
  HidFolders: {},
});

export const MachineFeatures = Html.component({
  name: "MachineFeatures",
  props: Schema.Struct({ machine: Machine, fleet: Fleet, receivedAt: Schema.DateTimeUtc }),
  model: Saves,
  message: Message,
}).make({
  init: () => ({
    repositories: SaveState.Idle(),
    roots: SaveState.Idle(),
    archive: SaveState.Idle(),
    sessions: SaveState.Idle(),
  }),
  onPropsChange: ({ machine }, previous) =>
    previous.machine.features.repositories && !machine.features.repositories
      ? Message.HidFolders()
      : undefined,
  update: {
    ChangedSave: ($, { field, state }) => $.evolve({ [field]: state }),
    HidFolders: ($) => $.evolve({ roots: SaveState.Idle(), archive: SaveState.Idle() }),
  },
  view: (h, saves) => {
    const { machine, fleet, receivedAt } = h.props;
    const { id: machineId, features } = machine;
    const repositoriesId = "repositories-" + machineId;
    const archiveId = "archive-" + machineId;
    const sessionsId = "sessions-" + machineId;

    const repositoryPaths = fleet.repositories
      .map(({ checkouts }) =>
        checkouts.flatMap((entry) => (entry.machineId === machineId ? [entry.checkout.path] : [])),
      )
      .filter((paths) => paths.length > 0);

    return SettingsSection(h, {
      title: "Features",
      status: SaveStatus(h, { state: saveSummary(saves) }),
      children: [
        SettingsRow(h, {
          title: featureLabels.repositories,
          description:
            "Turning this off hides the machine's repositories, and their deleted branches and stashes in Trash. Nothing is deleted.",
          htmlFor: repositoriesId,
          control: FeatureSwitch(h, {
            key: "repositories",
            props: {
              id: repositoriesId,
              machineId,
              feature: "repositories",
              enabled: features.repositories,
              descriptionId: repositoriesId + "-description",
            },
            onEmit: (state) => Message.ChangedSave({ field: "repositories", state }),
          }),
        }),
        features.repositories &&
          SettingsRow(h, {
            title: "Repository folders",
            description: "The agent searches up to 5 levels deep.",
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
          control: FeatureSwitch(h, {
            key: "sessions",
            props: {
              id: sessionsId,
              machineId,
              feature: "sessions",
              enabled: features.sessions,
              descriptionId: sessionsId + "-description",
            },
            onEmit: (state) => Message.ChangedSave({ field: "sessions", state }),
          }),
        }),
      ],
    });
  },
});
