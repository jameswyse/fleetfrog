import { Effect, Equal, Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { AppRoute } from "#/app/routes.ts";
import { currentFleet, fleetQuery } from "#/rpc/fleetQuery.ts";
import { Hub } from "#/rpc/Hub.ts";
import { save, SaveState, SaveStatus } from "#/ui/SaveState.ts";
import { SettingsRow, SettingsSection } from "#/ui/SettingsSection.ts";
import { SidebarPage } from "#/ui/SidebarLayout.ts";
import { Switch } from "#/ui/TextField.ts";
import { waitingForHub } from "#/ui/waitingForHub.ts";
import {
  AutomationPatch,
  AutomationSettings as Settings,
} from "@fleetfrog/protocol/domain/automation";

const Message = UiSchema.TaggedEnum({
  Chose: { patch: AutomationPatch },
  ReceivedSettings: {},
  FinishedSaving: { state: SaveState },
});

class SaveAutomation extends Command.Service<SaveAutomation>()("web/SaveAutomation", {
  args: { patch: AutomationPatch },
  success: Message,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Hub,
      (hub) => (change) =>
        save(hub.write((client) => client.UpdateAutomation(change))).pipe(
          Effect.map((state) => Message.FinishedSaving({ state })),
        ),
    ),
  );
}

export const Chores = Html.component({
  name: "Chores",
  props: Schema.Struct({ settings: Settings }),
  model: Schema.Struct({ chosen: Schema.NullOr(AutomationPatch), state: SaveState }),
  message: Message,
})
  .make({
    init: () => ({ chosen: null, state: SaveState.Idle() }),
    onPropsChange: ({ settings }, previous) =>
      Equal.equals(settings, previous.settings) ? undefined : Message.ReceivedSettings(),
    update: {
      Chose: ($, { patch }) =>
        $.model.state._tag === "Saving"
          ? $.model
          : $.set({ chosen: patch, state: SaveState.Saving() }).run(SaveAutomation.make({ patch })),
      ReceivedSettings: ($) => $.evolve({ chosen: null }),
      FinishedSaving: ($, { state }) =>
        $.set({ chosen: state._tag === "Failed" ? null : $.model.chosen, state }),
    },
    view: (h, { chosen, state }) => {
      const { updateAgents } = { ...h.props.settings, ...chosen };

      return SettingsSection(h, {
        title: "What FleetFrog does by itself",
        status: SaveStatus(h, { state }),
        children: [
          SettingsRow(h, {
            title: "Update agents",
            description:
              "Once the hub is updated, agents that allow updates follow, one machine at a time. If one doesn't come back, the others wait.",
            htmlFor: "update-agents",
            control: Switch(h, {
              id: "update-agents",
              label: "Update agents",
              descriptionId: "update-agents-description",
              checked: updateAgents,
              onToggle: (next) => Message.Chose({ patch: { updateAgents: next } }),
            }),
          }),
        ],
      });
    },
  })
  .pipe(Component.provide(SaveAutomation.layer));

export const AutomationSettings = Html.component({
  name: "AutomationSettings",
  props: Schema.Struct({ route: AppRoute.subset(["AutomationSettings"]) }),
  model: Schema.Null,
  message: Schema.Never,
  queries: { fleet: fleetQuery },
}).make({
  init: () => null,
  update: () => null,
  view: (h) => {
    const fleet = currentFleet(h.queries.fleet);

    return SidebarPage(h, {
      title: "Automation",
      content: [
        fleet === null
          ? waitingForHub(h, h.queries.fleet, "settings")
          : Chores(h, { key: "chores", props: { settings: fleet.automation } }),
      ],
    });
  },
});
