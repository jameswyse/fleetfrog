import { Effect, Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { Hub } from "#/rpc/Hub.ts";
import { save, SaveState } from "#/ui/SaveState.ts";
import { Switch } from "#/ui/TextField.ts";
import { MachineId } from "@fleetfrog/protocol/domain/machine";

import { featureLabels, SwitchedFeature } from "./featureLabels.ts";

const Message = UiSchema.TaggedEnum({
  Switched: { enabled: Schema.Boolean },
  FinishedSave: { state: SaveState },
  ReceivedSetting: {},
});

class SwitchFeature extends Command.Service<SwitchFeature>()("web/SwitchFeature", {
  args: { machineId: MachineId, feature: SwitchedFeature, enabled: Schema.Boolean },
  success: SaveState,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Hub,
      (hub) =>
        ({ machineId, feature, enabled }) =>
          feature === "menuBar"
            ? save(hub.write((client) => client.SetMenuBar({ machineId, visible: enabled })))
            : save(
                hub.write((client) => client.SetMachineFeature({ machineId, feature, enabled })),
              ),
    ),
  );
}

export const FeatureSwitch = Html.component({
  name: "FeatureSwitch",
  props: Schema.Struct({
    id: Schema.String,
    machineId: MachineId,
    feature: SwitchedFeature,
    enabled: Schema.Boolean,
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
                  SwitchFeature.make({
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
      const { id, feature, enabled } = h.props;

      return Switch(h, {
        id,
        label: featureLabels[feature],
        checked: chosen ?? enabled,
        descriptionId: id + "-description",
        onToggle: (next) => Message.Switched({ enabled: next }),
      });
    },
  })
  .pipe(Component.provide(SwitchFeature.layer));
