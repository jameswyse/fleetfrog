import { Schema } from "effect";
import { Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { agentNames } from "#/ui/agentNames.ts";
import { AgentIcon } from "#/ui/BrandIcon.ts";
import { finishSaving, SaveState, SaveStatus } from "#/ui/SaveState.ts";
import { HistoryTool } from "@fleetfrog/protocol/domain/history";
import { MachineId } from "@fleetfrog/protocol/domain/machine";

import { SaveMachine } from "../../fleet/SaveMachine.ts";
import { CollectedText, longCollectedText } from "./collectedText.ts";

const Message = UiSchema.TaggedEnum({
  Switched: { enabled: Schema.Boolean },
  FinishedSaving: { state: SaveState },
});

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
  events: SaveState,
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
      FinishedSaving: ($, { state }) => $.set({ state }).emit(state),
    },
    view: (h, { state }) => {
      const { machineId, tool, label, enabled, collected } = h.props;
      const counted = `collected-${machineId}-${tool}`;

      const lines = ({ sessions, days }: typeof CollectedText.Type) => [
        h.p.key("sessions").children(sessions),
        days !== null && h.p.key("days").children(days),
      ];

      return h.div.children(
        h.label.class("flex min-h-9 cursor-pointer items-center gap-2").children(
          h.input
            .attrs({
              type: "checkbox",
              "aria-label": label,
              "aria-describedby": collected === null ? undefined : counted,
            })
            .checked(enabled)
            .on("change", ({ checked }) => Message.Switched({ enabled: checked }))
            .class("size-4 shrink-0 accent-accent"),
          AgentIcon(h, tool),
          h.span.children(agentNames[tool]),
        ),
        h.div
          .class("grid ps-6 text-xs text-ink-muted tabular-nums *:[grid-area:1/1]")
          .children(
            h.div.class("invisible truncate").children(lines(longCollectedText)),
            collected !== null && h.div.attr("id", counted).children(lines(collected)),
          ),
        SaveStatus(h, { state }),
      );
    },
  })
  .pipe(Component.provide(SaveMachine.layer));
