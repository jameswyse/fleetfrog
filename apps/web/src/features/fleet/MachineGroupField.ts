import { Effect, Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { Hub } from "#/rpc/Hub.ts";
import { Select } from "#/ui/Select.ts";
import { Machine } from "@fleetfrog/protocol/domain/fleet";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { MachineGroup, MachineGroupId } from "@fleetfrog/protocol/domain/machineGroup";

import { save, SaveState } from "../settings/SaveState.ts";

const Message = UiSchema.TaggedEnum({
  Chose: { groupId: Schema.NullOr(MachineGroupId) },
  FinishedSave: { state: SaveState },
  ReceivedGroup: {},
});

class SetMachineGroup extends Command.Service<SetMachineGroup>()("web/SetMachineGroup", {
  args: { machineId: MachineId, groupId: Schema.NullOr(MachineGroupId) },
  success: SaveState,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Hub,
      (hub) => (update) => save(hub.write((client) => client.SetMachineGroup(update))),
    ),
  );
}

export const MachineGroupField = Html.component({
  name: "MachineGroupField",
  props: Schema.Struct({
    id: Schema.String,
    machine: Machine,
    groups: Schema.Array(MachineGroup),
  }),
  model: Schema.Struct({
    chosen: Schema.NullOr(Schema.Struct({ groupId: Schema.NullOr(MachineGroupId) })),
  }),
  message: Message,
  events: SaveState,
  restore: false,
})
  .make({
    init: () => ({ chosen: null }),
    onPropsChange: ({ machine }, previous) =>
      machine.groupId === previous.machine.groupId ? undefined : Message.ReceivedGroup(),
    update: {
      Chose: ($, { groupId }) =>
        $.evolve({ chosen: { groupId } })
          .run(
            Command.map(SetMachineGroup.make({ machineId: $.props.machine.id, groupId }), (state) =>
              Message.FinishedSave({ state }),
            ),
          )
          .emit(SaveState.Saving()),
      FinishedSave: ($, { state }) =>
        $.evolve({ chosen: state._tag === "Failed" ? null : $.model.chosen }).emit(state),
      ReceivedGroup: ($) => $.evolve({ chosen: null }),
    },
    view: (h, { chosen }) => {
      const { id, machine, groups } = h.props;
      const current = chosen === null ? machine.groupId : chosen.groupId;

      return Select(h, {
        className: "w-64 max-w-full",
        element: h.select
          .attrs({ id, "aria-describedby": id + "-description" })
          .value(current ?? "")
          .disabled(h.isRunning(SetMachineGroup))
          .on("change", ({ value }) =>
            Message.Chose({ groupId: groups.find((group) => group.id === value)?.id ?? null }),
          ),
        children: [
          h.option.key("none").attr("value", "").children("No group"),
          ...groups.map((group) =>
            h.option.key(group.id).attr("value", group.id).children(group.name),
          ),
        ],
      });
    },
  })
  .pipe(Component.provide(SetMachineGroup.layer));
