import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { EnablePermission, managed } from "#/features/settings/agents/EnablePermission.ts";
import { currentFleet, repositoryQuery } from "#/rpc/fleetQuery.ts";
import { SaveState, SaveStatus } from "#/ui/SaveState.ts";
import { SettingsRow, SettingsSection } from "#/ui/SettingsSection.ts";
import { waitingForHub } from "#/ui/waitingForHub.ts";
import { supports } from "@fleetfrog/protocol/domain/agentFeature";
import { Machine } from "@fleetfrog/protocol/domain/fleet";

import { ArchiveFolderField } from "./ArchiveFolderField.ts";
import { featureLabels } from "./featureLabels.ts";
import { FeatureSwitch } from "./FeatureSwitch.ts";
import { RepositoryFolders } from "./RepositoryFolders.ts";

const LatestSave = Schema.Struct({
  field: Schema.Literals(["repositories", "roots", "archive", "sessions", "menuBar"]),
  state: SaveState,
});

const Message = UiSchema.TaggedEnum({ ChangedSave: LatestSave.fields });

export const MachineFeatures = Html.component({
  name: "MachineFeatures",
  props: Schema.Struct({ machine: Machine, receivedAt: Schema.DateTimeUtc }),
  model: LatestSave,
  message: Message,
  queries: {
    fleet: {
      ...repositoryQuery,
      args: ({ props: { machine } }) =>
        machine.features.repositories ? repositoryQuery.args() : undefined,
    },
  },
}).make({
  init: () => ({ field: "repositories", state: SaveState.Idle() }),
  update: {
    ChangedSave: ($, { field, state }) =>
      state._tag === "Saved" && field !== $.model.field ? $.model : $.set({ field, state }),
  },
  view: (h, latest) => {
    const { machine, receivedAt } = h.props;
    const { id: machineId, features } = machine;
    const repositoriesId = "repositories-" + machineId;
    const archiveId = "archive-" + machineId;
    const sessionsId = "sessions-" + machineId;
    const menuBarId = "menu-bar-" + machineId;

    const repositoriesOffOnMachine =
      supports(machine, "repositories") && machine.allowsRepositories === false;

    const menuBarVisible =
      machine.connection._tag === "Online"
        ? machine.connection.capabilities.menuBarVisible
        : undefined;

    const savingMenuBar = latest.field === "menuBar" && latest.state._tag === "Saving";

    const repositoryPaths = currentFleet(h.queries.fleet)
      ?.repositories.map(({ checkouts }) =>
        checkouts.flatMap((entry) => (entry.machineId === machineId ? [entry.checkout.path] : [])),
      )
      .filter((paths) => paths.length > 0);

    return SettingsSection(h, {
      title: "Features",
      status: SaveStatus(h, { state: latest.state }),
      children: [
        repositoriesOffOnMachine &&
          SettingsRow(h, {
            title: featureLabels.repositories,
            description: managed(machine)
              ? "Turned off on the machine."
              : h.span.children(
                  "Turned off on the machine. To turn it on, run ",
                  h.code.children("fleetfrog agent allow repositories"),
                  " there.",
                ),
            ...(managed(machine) && {
              control: EnablePermission(h, {
                key: "enable-repositories",
                props: { machine, tier: "repositories" },
              }),
            }),
          }),
        supports(machine, "repositories") &&
          !repositoriesOffOnMachine &&
          SettingsRow(h, {
            title: featureLabels.repositories,
            description:
              "Turning this off hides them, and their deleted branches and stashes in Trash. Nothing is deleted.",
            htmlFor: repositoriesId,
            control: FeatureSwitch(h, {
              key: "repositories",
              props: {
                id: repositoriesId,
                machineId,
                feature: "repositories",
                enabled: features.repositories,
              },
              onEmit: (state) => Message.ChangedSave({ field: "repositories", state }),
            }),
          }),
        features.repositories &&
          SettingsRow(h, {
            title: "Repository folders",
            description: "Searched up to 5 levels deep.",
            children: [
              repositoryPaths === undefined
                ? waitingForHub(h, h.queries.fleet, "pane", "Repositories")
                : RepositoryFolders(h, {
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
        supports(machine, "sessions") &&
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
              },
              onEmit: (state) => Message.ChangedSave({ field: "sessions", state }),
            }),
          }),
        (menuBarVisible !== undefined || savingMenuBar) &&
          SettingsRow(h, {
            title: featureLabels.menuBar,
            description:
              "Shows this Mac, your plan limits and any alerts in its menu bar. Turn off Agent sessions to leave out limits and alerts.",
            htmlFor: menuBarId,
            control: FeatureSwitch(h, {
              key: "menuBar",
              props: {
                id: menuBarId,
                machineId,
                feature: "menuBar",
                enabled: menuBarVisible === true,
              },
              onEmit: (state) => Message.ChangedSave({ field: "menuBar", state }),
            }),
          }),
      ],
    });
  },
});
