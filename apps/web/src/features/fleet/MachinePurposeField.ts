import { Effect, Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { Hub } from "#/rpc/Hub.ts";
import { save, SaveState } from "#/ui/SaveState.ts";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { MachinePurpose } from "@fleetfrog/protocol/domain/machineFeature";

import { PurposeSelect } from "./PurposeSelect.ts";

const Message = UiSchema.TaggedEnum({
  Chose: { purpose: Schema.NullOr(MachinePurpose) },
  FinishedSave: { state: SaveState },
  ReceivedPurpose: {},
});

class SetMachinePurpose extends Command.Service<SetMachinePurpose>()("web/SetMachinePurpose", {
  args: { machineId: MachineId, purpose: Schema.NullOr(MachinePurpose) },
  success: SaveState,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Hub,
      (hub) => (update) => save(hub.write((client) => client.SetMachinePurpose(update))),
    ),
  );
}

export const MachinePurposeField = Html.component({
  name: "MachinePurposeField",
  props: Schema.Struct({
    id: Schema.String,
    machineId: MachineId,
    purpose: Schema.NullOr(MachinePurpose),
  }),
  model: Schema.Struct({
    chosen: Schema.NullOr(Schema.Struct({ purpose: Schema.NullOr(MachinePurpose) })),
  }),
  message: Message,
  events: SaveState,
})
  .make({
    init: () => ({ chosen: null }),
    onPropsChange: ({ purpose }, previous) =>
      purpose === previous.purpose ? undefined : Message.ReceivedPurpose(),
    update: {
      Chose: ($, { purpose }) =>
        $.evolve({ chosen: { purpose } })
          .run(
            Command.map(
              SetMachinePurpose.make({ machineId: $.props.machineId, purpose }),
              (state) => Message.FinishedSave({ state }),
            ),
          )
          .emit(SaveState.Saving()),
      FinishedSave: ($, { state }) =>
        $.evolve({ chosen: state._tag === "Failed" ? null : $.model.chosen }).emit(state),
      ReceivedPurpose: ($) => $.evolve({ chosen: null }),
    },
    view: (h, { chosen }) =>
      PurposeSelect(h, {
        id: h.props.id,
        purpose: chosen === null ? h.props.purpose : chosen.purpose,
        disabled: h.isRunning(SetMachinePurpose),
        onChoose: (purpose) => Message.Chose({ purpose }),
      }),
  })
  .pipe(Component.provide(SetMachinePurpose.layer));
