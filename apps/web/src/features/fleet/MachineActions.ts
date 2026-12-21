import { Effect, Layer, Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { AppRoute } from "#/app/routes.ts";
import { Hub } from "#/rpc/Hub.ts";
import { Button } from "#/ui/Button.ts";
import { Dialog } from "#/ui/Dialog.ts";
import { Fleet, Machine, machineLabel } from "@fleetfrog/protocol/domain/fleet";
import { MachineId } from "@fleetfrog/protocol/domain/machine";

import { SettingsRow, SettingsSection } from "../settings/SettingsSection.ts";
import { AgentUpdate } from "./AgentUpdate.ts";

export const ActionMessage = UiSchema.TaggedEnum({
  RequestedRescan: {},
  StartedRescan: {},
  FailedRescan: { message: Schema.String },
  RequestedRemoval: {},
  CancelledRemoval: {},
  ConfirmedRemoval: {},
  RemovedMachine: {},
  FailedRemoval: { message: Schema.String },
});

const RescanState = UiSchema.TaggedEnum({
  Idle: {},
  Started: {},
  Failed: { message: Schema.String },
});

export const RemovalEvent = UiSchema.TaggedEnum({
  ConfirmedRemoval: { machine: Machine },
  CancelledRemoval: {},
  RemovedMachine: {},
});

class Rescan extends Command.Service<Rescan>()("web/Rescan", {
  args: { machineId: MachineId },
  success: ActionMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Hub,
      (hub) =>
        ({ machineId }) =>
          hub
            .write((client) => client.Refresh({ target: { _tag: "Machine", machineId } }))
            .pipe(
              Effect.match({
                onFailure: (error) =>
                  ActionMessage.FailedRescan({
                    message:
                      error._tag === "HubRequestUnconfirmed"
                        ? error.message
                        : "Couldn't start a rescan. " + error.message,
                  }),
                onSuccess: () => ActionMessage.StartedRescan(),
              }),
            ),
    ),
  );
}
export class RemoveMachine extends Command.Service<RemoveMachine>()("web/RemoveMachine", {
  args: { machineId: MachineId },
  success: ActionMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Hub,
      (hub) =>
        ({ machineId }) =>
          hub
            .write((client) => client.RemoveMachine({ machineId }))
            .pipe(
              Effect.match({
                onFailure: ({ message }) => ActionMessage.FailedRemoval({ message }),
                onSuccess: () => ActionMessage.RemovedMachine(),
              }),
            ),
    ),
  );
}

export const MachineActions = Html.component({
  name: "MachineActions",
  props: Schema.Struct({ fleet: Fleet, machine: Machine }),
  model: Schema.Struct({
    rescan: RescanState,
    open: Schema.Boolean,
    error: Schema.String,
    removing: Schema.Boolean,
  }),
  message: ActionMessage,
  events: RemovalEvent,
  restore: false,
})
  .make({
    init: () => ({ rescan: RescanState.Idle(), open: false, error: "", removing: false }),
    update: {
      RequestedRescan: ($) => $.run(Rescan.make({ machineId: $.props.machine.id })),
      StartedRescan: ($) => $.evolve({ rescan: RescanState.Started() }),
      FailedRescan: ($, { message }) => $.evolve({ rescan: RescanState.Failed({ message }) }),
      RequestedRemoval: ($) => $.evolve({ open: true, error: "" }),
      CancelledRemoval: ($) =>
        $.model.removing
          ? $.model
          : $.evolve({ open: false }).emit(RemovalEvent.CancelledRemoval()),
      ConfirmedRemoval: ($) =>
        !$.model.open || $.model.removing
          ? $.model
          : $.evolve({ removing: true, error: "" })
              .emit(RemovalEvent.ConfirmedRemoval({ machine: $.props.machine }))
              .run(RemoveMachine.make({ machineId: $.props.machine.id })),
      RemovedMachine: ($) =>
        $.evolve({ removing: false, open: false }).emit(RemovalEvent.RemovedMachine()),
      FailedRemoval: ($, { message }) => $.evolve({ removing: false, error: message }),
    },
    view: (h, model) => {
      const { machine, fleet } = h.props;
      const rescanning = h.isRunning(Rescan);

      return SettingsSection(h, {
        title: "Actions",
        children: [
          AgentUpdate(h, { key: "update", props: { machine, fleet } }),
          SettingsRow(h, {
            title: "Rescan",
            description: "Search the repository folders and read every checkout again now.",
            control: Button(h, {
              disabled: machine.connection._tag === "Offline" || rescanning,
              onPress: ActionMessage.RequestedRescan(),
            }).children(rescanning ? "Requesting rescan…" : "Rescan now"),
            ...(model.rescan._tag !== "Idle" && {
              children: [
                h.p
                  .attr("role", "status")
                  .class("text-sm")
                  .children(
                    model.rescan._tag === "Started"
                      ? h.span
                          .class("text-clean")
                          .children("Rescan requested. The Repos page updates when it finishes.")
                      : h.span.class("text-danger").children(model.rescan.message),
                  ),
              ],
            }),
          }),
          SettingsRow(h, {
            title: "Activity",
            description: "Actions and changes that involved this machine.",
            control: h.a
              .attr("href", AppRoute.Activity.href({ search: { machines: [machine.id] } }))
              .class(
                "inline-flex min-h-9 items-center rounded-md border border-line px-3 text-sm font-medium hover:bg-surface-raised",
              )
              .children("View activity"),
          }),
          SettingsRow(h, {
            title: "Remove machine",
            description:
              "Disconnects its agent and revokes its token. Its repositories leave the Repos page until it is paired again.",
            control: Button(h, {
              tone: "danger",
              onPress: ActionMessage.RequestedRemoval(),
            }).children("Remove machine…"),
          }),
          Dialog(h, {
            key: "remove",
            title: "Remove " + machineLabel(machine) + "?",
            open: model.open,
            onClose: ActionMessage.CancelledRemoval(),
            dismissible: !model.removing,
            content: [
              h.form
                .class("space-y-4 text-sm")
                .on("submit", ActionMessage.ConfirmedRemoval())
                .children(
                  h.p(
                    "Its agent will be disconnected and its token will stop working. Its repositories disappear from the Repos page. To add it back, pair it again.",
                  ),
                  model.error !== "" &&
                    h.p.attr("role", "alert").class("text-danger").children(model.error),
                  h.div.class("flex justify-end gap-3").children(
                    Button(h, {
                      onPress: ActionMessage.CancelledRemoval(),
                      disabled: model.removing,
                    }).children("Cancel"),
                    Button(h, {
                      tone: "danger",
                      type: "submit",
                      disabled: model.removing,
                    }).children(model.removing ? "Removing…" : "Remove machine"),
                  ),
                ),
            ],
          }),
        ],
      });
    },
  })
  .pipe(Component.provide(Layer.merge(Rescan.layer, RemoveMachine.layer)));
