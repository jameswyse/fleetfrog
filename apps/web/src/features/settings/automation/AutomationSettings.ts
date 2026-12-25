import { Effect, Schema, Semaphore } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { AppRoute } from "#/app/routes.ts";
import { currentFleet, fleetQuery, patchFleet } from "#/rpc/fleetQuery.ts";
import { Hub, HubRequestError } from "#/rpc/Hub.ts";
import { Now } from "#/ui/RelativeTime.ts";
import { finishSaving, SaveState, SaveStatus } from "#/ui/SaveState.ts";
import { Select } from "#/ui/Select.ts";
import { SettingsRow, SettingsSection } from "#/ui/SettingsSection.ts";
import { SidebarPage } from "#/ui/SidebarLayout.ts";
import { Switch } from "#/ui/TextField.ts";
import { waitingForHub } from "#/ui/waitingForHub.ts";
import { AutomationPatch, trashDays } from "@fleetfrog/protocol/domain/automation";
import { Fleet } from "@fleetfrog/protocol/domain/fleet";

import { confirmEmptyTrash } from "./confirmEmptyTrash.ts";

const Message = UiSchema.TaggedEnum({
  Chose: { patch: AutomationPatch },
  AskedToEmptyTrash: { days: Schema.Literals(trashDays) },
  Cancelled: {},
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
  props: Schema.Struct({ fleet: Fleet }),
  model: Schema.Struct({
    confirming: Schema.NullOr(Schema.Literals(trashDays)),
    state: SaveState,
  }),
  message: Message,
  queries: { now: { query: Now, args: () => ({}) } },
})
  .make({
    init: () => ({ confirming: null, state: SaveState.Idle() }),
    update: {
      Chose: ($, { patch }) =>
        $.evolve({ confirming: null }).run(
          SaveAutomation.make({ patch }).pipe(finishSaving(Message.FinishedSaving)),
        ),
      AskedToEmptyTrash: ($, { days }) => $.evolve({ confirming: days }),
      Cancelled: ($) => $.evolve({ confirming: null }),
      FinishedSaving: ($, { state }) => $.evolve({ state }),
    },
    view: (h, { confirming, state }) => {
      const { automation, machines } = h.props.fleet;
      const { updateAgents, emptyTrashDays } = automation;
      const now = AsyncResult.isSuccess(h.queries.now) ? h.queries.now.value : null;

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
          SettingsRow(h, {
            title: "Empty the repos trash",
            description:
              "Permanently deletes old checkouts from the trash on each machine that allows it. Branches and stashes you deleted on their own stay.",
            htmlFor: "empty-trash",
            control: Select(h, {
              element: h.select
                .attrs({ id: "empty-trash", "aria-describedby": "empty-trash-description" })
                .value(String(confirming ?? emptyTrashDays ?? ""))
                .on("change", ({ value }) => {
                  const days = trashDays.find((choice) => String(choice) === value);

                  return days === undefined
                    ? Message.Chose({ patch: { emptyTrashDays: null } })
                    : Message.AskedToEmptyTrash({ days });
                }),
              children: [
                h.option.key("never").attr("value", "").children("Never"),
                ...trashDays.map((days) =>
                  h.option
                    .key(String(days))
                    .attr("value", String(days))
                    .children(`After ${days} days`),
                ),
              ],
            }),
          }),
          confirming !== null &&
            now !== null &&
            confirmEmptyTrash(h, {
              machines,
              days: confirming,
              now,
              onClose: Message.Cancelled(),
              onConfirm: Message.Chose({ patch: { emptyTrashDays: confirming } }),
            }),
        ],
      });
    },
  })
  .pipe(Component.provide([SaveAutomation.layer, Now.layer]));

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
          : Chores(h, { key: "chores", props: { fleet } }),
      ],
    });
  },
});
