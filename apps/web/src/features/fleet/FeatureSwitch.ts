import { Effect, Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { Hub } from "#/rpc/Hub.ts";
import { save, SaveState } from "#/ui/SaveState.ts";
import { Switch } from "#/ui/TextField.ts";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { MachineFeature } from "@fleetfrog/protocol/domain/machineFeature";

import { featureLabels } from "./featureLabels.ts";

const Message = UiSchema.TaggedEnum({
  Switched: { enabled: Schema.Boolean },
  FinishedSave: { state: SaveState },
  ReceivedSetting: {},
});

class SetMachineFeature extends Command.Service<SetMachineFeature>()("web/SetMachineFeature", {
  args: { machineId: MachineId, feature: MachineFeature, enabled: Schema.Boolean },
  success: SaveState,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Hub,
      (hub) => (update) => save(hub.write((client) => client.SetMachineFeature(update))),
    ),
  );
}

export const FeatureSwitch = Html.component({
  name: "FeatureSwitch",
  props: Schema.Struct({
    id: Schema.String,
    machineId: MachineId,
    feature: MachineFeature,
    enabled: Schema.Boolean,
    descriptionId: Schema.optionalKey(Schema.String),
  }),
  model: Schema.Struct({ chosen: Schema.NullOr(Schema.Boolean), saving: Schema.Boolean }),
  message: Message,
  events: SaveState,
})
  .make({
    init: () => ({ chosen: null, saving: false }),
    onPropsChange: ({ enabled }, previous) =>
      enabled === previous.enabled ? undefined : Message.ReceivedSetting(),
    update: {
      Switched: ($, { enabled }) =>
        $.model.saving
          ? $.model
          : $.set({ chosen: enabled, saving: true })
              .run(
                Command.map(
                  SetMachineFeature.make({
                    machineId: $.props.machineId,
                    feature: $.props.feature,
                    enabled,
                  }),
                  (state) => Message.FinishedSave({ state }),
                ),
              )
              .emit(SaveState.Saving()),
      FinishedSave: ($, { state }) =>
        $.set({ chosen: state._tag === "Failed" ? null : $.model.chosen, saving: false }).emit(
          state,
        ),
      ReceivedSetting: ($) => $.evolve({ chosen: null }),
    },
    view: (h, { chosen }) => {
      const { id, feature, enabled, descriptionId } = h.props;

      return Switch(h, {
        id,
        label: featureLabels[feature],
        checked: chosen ?? enabled,
        ...(descriptionId !== undefined && { descriptionId }),
        onToggle: (next) => Message.Switched({ enabled: next }),
      });
    },
  })
  .pipe(Component.provide(SetMachineFeature.layer));
