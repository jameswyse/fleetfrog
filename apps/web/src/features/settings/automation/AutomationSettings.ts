import { Effect, Schema, Semaphore } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { AppRoute } from "#/app/routes.ts";
import { currentFleet, fleetQuery, patchFleet } from "#/rpc/fleetQuery.ts";
import { Hub, HubRequestError } from "#/rpc/Hub.ts";
import { finishSaving, SaveState, SaveStatus } from "#/ui/SaveState.ts";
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
  FinishedSaving: { state: SaveState },
});

class SaveAutomation extends Command.Service<SaveAutomation>()("web/SaveAutomation", {
  args: { patch: AutomationPatch },
  success: Schema.Void,
  error: HubRequestError,
  optimistic: ({ patch }) => [
    patchFleet((fleet) => ({ ...fleet, automation: { ...fleet.automation, ...patch } })),
  ],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const hub = yield* Hub;
      const lock = yield* Semaphore.make(1);

      return (change) => hub.write((client) => lock.withPermit(client.UpdateAutomation(change)));
    }),
  );
}

export const Chores = Html.component({
  name: "Chores",
  props: Schema.Struct({ settings: Settings }),
  model: Schema.Struct({ state: SaveState }),
  message: Message,
})
  .make({
    init: () => ({ state: SaveState.Idle() }),
    update: {
      Chose: ($, { patch }) =>
        $.run(SaveAutomation.make({ patch }).pipe(finishSaving(Message.FinishedSaving))),
      FinishedSaving: ($, { state }) => $.set({ state }),
    },
    view: (h, { state }) => {
      const { updateAgents } = h.props.settings;

      return SettingsSection(h, {
        title: "What FleetFrog does by itself",
        status: SaveStatus(h, { state: h.isRunning(SaveAutomation) ? SaveState.Saving() : state }),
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
