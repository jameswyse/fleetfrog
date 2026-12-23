import { Effect, Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { Hub } from "#/rpc/Hub.ts";
import { Button } from "#/ui/Button.ts";
import { Dialog } from "#/ui/Dialog.ts";
import { Machine, machineLabel } from "@fleetfrog/protocol/domain/fleet";
import { MachineId } from "@fleetfrog/protocol/domain/machine";

const Message = UiSchema.TaggedEnum({
  Cancelled: {},
  Confirmed: {},
  RemovedMachine: {},
  FailedRemoval: { message: Schema.String },
});

export const RemovalEvent = UiSchema.TaggedEnum({ CancelledRemoval: {}, RemovedMachine: {} });

class RemoveMachine extends Command.Service<RemoveMachine>()("web/RemoveMachine", {
  args: { machineId: MachineId },
  success: Message,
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
                onFailure: ({ message }) => Message.FailedRemoval({ message }),
                onSuccess: () => Message.RemovedMachine(),
              }),
            ),
    ),
  );
}

export const RemoveMachineDialog = Html.component({
  name: "RemoveMachineDialog",
  props: Schema.Struct({ machine: Machine }),
  model: Schema.Struct({ error: Schema.String, removing: Schema.Boolean }),
  message: Message,
  events: RemovalEvent,
})
  .make({
    init: () => ({ error: "", removing: false }),
    update: {
      Cancelled: ($) => ($.model.removing ? $.model : $.emit(RemovalEvent.CancelledRemoval())),
      Confirmed: ($) =>
        $.model.removing
          ? $.model
          : $.evolve({ removing: true, error: "" }).run(
              RemoveMachine.make({ machineId: $.props.machine.id }),
            ),
      RemovedMachine: ($) => $.emit(RemovalEvent.RemovedMachine()),
      FailedRemoval: ($, { message }) => $.evolve({ removing: false, error: message }),
    },
    view: (h, { error, removing }) =>
      Dialog(h, {
        key: "remove",
        title: "Remove " + machineLabel(h.props.machine) + "?",
        open: true,
        onClose: Message.Cancelled(),
        dismissible: !removing,
        content: [
          h.form
            .class("space-y-4 text-sm")
            .on("submit", Message.Confirmed())
            .children(
              h.p(
                "This disconnects the agent, revokes its token and removes this machine's checkouts from Repos. It also deletes the machine's settings and performance history from the hub. Sessions already collected stay.",
              ),
              h.p(
                "If you pair it again, it starts with the default settings, including collecting sessions from every coding agent.",
              ),
              error !== "" && h.p.attr("role", "alert").class("text-danger").children(error),
              h.div
                .class("flex flex-wrap justify-end gap-3")
                .children(
                  Button(h, { onPress: Message.Cancelled(), disabled: removing }).children(
                    "Cancel",
                  ),
                  Button(h, { tone: "danger", type: "submit", disabled: removing }).children(
                    removing ? "Removing…" : "Remove machine",
                  ),
                ),
            ),
        ],
      }),
  })
  .pipe(Component.provide(RemoveMachine.layer));
