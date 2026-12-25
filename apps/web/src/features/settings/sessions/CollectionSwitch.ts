import { Schema } from "effect";
import { Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { finishSaving, SaveState, SaveStatus } from "#/ui/SaveState.ts";
import { HistoryTool } from "@fleetfrog/protocol/domain/history";
import { MachineId } from "@fleetfrog/protocol/domain/machine";

import { SaveMachine } from "../../fleet/SaveMachine.ts";
import { CollectedText, longCollectedText } from "./collectedText.ts";

const Message = UiSchema.TaggedEnum({
  Switched: { enabled: Schema.Boolean },
  FinishedSaving: { state: SaveState },
});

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
  model: Schema.Struct({ state: SaveState }),
  message: Message,
})
  .make({
    init: () => ({ state: SaveState.Idle() }),
    update: {
      Switched: ($, { enabled }) =>
        $.model.state._tag === "Saving"
          ? $.model
          : $.set({ state: SaveState.Saving() }).run(
              SaveMachine.make({
                machineId: $.props.machineId,
                change: { _tag: "Collection", tool: $.props.tool, enabled },
              }).pipe(finishSaving(Message.FinishedSaving)),
            ),
      FinishedSaving: ($, { state }) => $.set({ state }),
    },
    view: (h, { state }) => {
      const { machineId, tool, label, enabled, collected } = h.props;
      const counted = `collected-${machineId}-${tool}`;

      const lines = ({ sessions, days }: typeof CollectedText.Type) => [
        h.p.key("sessions").children(sessions),
        days !== null && h.p.key("days").class("text-xs").children(days),
      ];

      return h.div.class("space-y-1").children(
        h.div.class("flex items-start gap-x-2").children(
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
                .checked(enabled)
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
  .pipe(Component.provide(SaveMachine.layer));
