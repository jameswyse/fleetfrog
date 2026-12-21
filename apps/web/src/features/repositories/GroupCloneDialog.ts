import { Schema } from "effect";
import { Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { Button } from "#/ui/Button.ts";
import { Dialog } from "#/ui/Dialog.ts";
import { Fleet, Repository, machineLabel } from "@fleetfrog/protocol/domain/fleet";
import { MachineId } from "@fleetfrog/protocol/domain/machine";

import { cloneBlocker } from "../actions/actionAvailability.ts";
import { ActionEvents, ready, submission } from "../actions/ActionForm.ts";
import { StartBatch, startBatch, batchResults } from "../actions/StartBatch.ts";
import { missingOn } from "./groupCloneDestinations.ts";
import { MachineClones, cloneEvents } from "./MachineClones.ts";

const Props = Schema.Struct({
  fleet: Fleet,
  groupName: Schema.String,
  repositories: Schema.Array(Repository),
});

const Message = UiSchema.TaggedEnum({
  ChoseMachine: { id: MachineId },
  ...cloneEvents,
  ...batchResults,
});

function choices({ fleet, repositories }: typeof Props.Type) {
  return fleet.machines.map((machine) => ({
    machine,
    missing: missingOn(repositories, machine).length,
    blocked: cloneBlocker(machine),
  }));
}

export const GroupCloneDialog = Html.component({
  name: "GroupCloneDialog",
  props: Props,
  model: Schema.Struct({ ...submission, machineId: Schema.NullOr(MachineId) }),
  message: Message,
  events: ActionEvents,
  restore: false,
})
  .make({
    init: ({ props }) => {
      return {
        ...ready,
        machineId:
          choices(props).find(({ missing, blocked }) => missing > 0 && blocked === null)?.machine
            .id ?? null,
      };
    },
    update: {
      ChoseMachine: ($, { id }) => $.evolve({ machineId: id }),
      Closed: ($) => $.emit(ActionEvents.Closed()),
      Submitted: ($, { clones }) =>
        $.model.pending
          ? $.model
          : $.evolve({ pending: true, error: null }).run(
              startBatch({ _tag: "CloneRepositories", groupName: $.props.groupName, clones }),
            ),
      Started: ($, { batchId }) => $.evolve(ready).emit(ActionEvents.Started({ batchId })),
      FailedToConfirm: ($, { error }) => $.evolve({ pending: false, error }),
    },
    view: (h, model) => {
      const { fleet, groupName, repositories } = h.props;

      const machines = choices(h.props);
      const machine = fleet.machines.find(({ id }) => id === model.machineId) ?? null;
      const everywhere = machines.every(({ missing }) => missing === 0);

      return Dialog(h, {
        key: "groupClone",
        title: `Clone ${groupName} to a machine`,
        open: true,
        onClose: Message.Closed(),
        content: [
          h.p.attr("role", "status").class("text-danger").children(model.error?.message),
          ...(everywhere
            ? [
                h.div
                  .class("space-y-4 text-sm")
                  .children(
                    h.p("Every paired machine already has these repositories."),
                    h.div
                      .class("flex justify-end")
                      .children(Button(h, { onPress: Message.Closed() }).children("Close")),
                  ),
              ]
            : [
                h.div.class("space-y-4 text-sm").children(
                  h.p(
                    "Clones each repository the machine doesn't have yet into its repository folders, using the same folder as on your other machines where it can.",
                  ),
                  h.fieldset.class("min-w-0 space-y-1.5").children(
                    h.legend.class("mb-2 font-medium").children("Machine"),
                    machines.map(({ machine: candidate, missing, blocked }) => {
                      const note =
                        blocked !== null
                          ? blocked
                          : missing === 0
                            ? "Has all of them"
                            : `${missing} missing`;

                      return h.label
                        .key(candidate.id)
                        .class(
                          "flex cursor-pointer items-center gap-2.5 rounded-md border border-line px-3 py-2 has-checked:border-accent has-checked:bg-accent-soft has-disabled:cursor-not-allowed has-disabled:opacity-60",
                        )
                        .children(
                          h.input
                            .attr("type", "radio")
                            .attr("name", "machine")
                            .checked(model.machineId === candidate.id)
                            .disabled(model.pending || blocked !== null || missing === 0)
                            .on("change", () => Message.ChoseMachine({ id: candidate.id }))
                            .class("size-4 accent-accent"),
                          h.span.class("font-medium").children(machineLabel(candidate)),
                          h.span.class("ms-auto text-ink-muted").children(note),
                        );
                    }),
                  ),
                  machine === null
                    ? h.div
                        .class("flex justify-end")
                        .children(Button(h, { onPress: Message.Closed() }).children("Cancel"))
                    : MachineClones(h, {
                        key: machine.id,
                        props: { fleet, pending: model.pending, machine, repositories },
                        onEmit: {
                          Closed: () => Message.Closed(),
                          Submitted: Message.Submitted,
                        },
                      }),
                ),
              ]),
        ],
      });
    },
  })
  .pipe(Component.provide(StartBatch.layer));
