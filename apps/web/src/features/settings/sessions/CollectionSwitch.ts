import { Effect, Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { Hub } from "#/rpc/Hub.ts";
import { save, SaveState, SaveStatus } from "#/ui/SaveState.ts";
import { HistoryTool } from "@fleetfrog/protocol/domain/history";
import { MachineId } from "@fleetfrog/protocol/domain/machine";

import { CollectedText, longCollectedText } from "./collectedText.ts";

const Message = UiSchema.TaggedEnum({
  Switched: { enabled: Schema.Boolean },
  ReceivedSetting: {},
  FinishedSaving: { state: SaveState },
});

class SaveCollection extends Command.Service<SaveCollection>()("web/SaveCollection", {
  args: { machineId: MachineId, tool: HistoryTool, enabled: Schema.Boolean },
  success: Message,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Hub,
      (hub) => (setting) =>
        save(hub.write((client) => client.SetSessionCollection(setting))).pipe(
          Effect.map((state) => Message.FinishedSaving({ state })),
        ),
    ),
  );
}

export function collectionSwitchId(machine: MachineId, tool: HistoryTool) {
  return `collect-${machine}-${tool}`;
}

export const CollectionSwitch = Html.component({
  name: "CollectionSwitch",
  props: Schema.Struct({
    machineId: MachineId,
    tool: HistoryTool,
    label: Schema.String,
    enabled: Schema.Boolean,
    collected: Schema.NullOr(CollectedText),
  }),
  model: Schema.Struct({ chosen: Schema.NullOr(Schema.Boolean), state: SaveState }),
  message: Message,
})
  .make({
    init: () => ({ chosen: null, state: SaveState.Idle() }),
    onPropsChange: ({ enabled }, previous) =>
      enabled === previous.enabled ? undefined : Message.ReceivedSetting(),
    update: {
      Switched: ($, { enabled }) =>
        $.model.state._tag === "Saving"
          ? $.model
          : $.set({ chosen: enabled, state: SaveState.Saving() }).run(
              SaveCollection.make({ machineId: $.props.machineId, tool: $.props.tool, enabled }),
            ),
      ReceivedSetting: ($) => $.evolve({ chosen: null }),
      FinishedSaving: ($, { state }) =>
        $.set({ chosen: state._tag === "Failed" ? null : $.model.chosen, state }),
    },
    view: (h, { chosen, state }) => {
      const { machineId, tool, label, enabled, collected } = h.props;
      const counted = `collected-${machineId}-${tool}`;

      const lines = ({ sessions, days }: typeof CollectedText.Type) => [
        h.p.key("sessions").children(sessions),
        days !== null && h.p.key("days").class("text-xs @max-2xl:hidden").children(days),
      ];

      return h.div.class("space-y-1").children(
        h.div.class("flex flex-wrap items-start gap-x-2 @2xl:flex-nowrap").children(
          h.label
            .class("-mx-2.5 -mt-2 -mb-3 grid size-9 shrink-0 cursor-pointer place-items-center")
            .children(
              h.input
                .attrs({
                  id: collectionSwitchId(machineId, tool),
                  type: "checkbox",
                  "aria-label": label,
                  "aria-describedby": collected === null ? undefined : counted,
                })
                .checked(chosen ?? enabled)
                .on("change", ({ checked }) => Message.Switched({ enabled: checked }))
                .class("size-4 accent-accent"),
            ),
          h.div
            .class("grid min-w-0 text-ink-muted tabular-nums *:[grid-area:1/1]")
            .children(
              h.div.class("invisible").children(lines(longCollectedText)),
              collected !== null && h.div.attr("id", counted).children(lines(collected)),
            ),
        ),
        SaveStatus(h, { state }),
      );
    },
  })
  .pipe(Component.provide(SaveCollection.layer));
