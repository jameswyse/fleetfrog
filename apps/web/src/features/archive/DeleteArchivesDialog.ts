import { Array, Schema } from "effect";
import { Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { plural } from "#/ui/plural.ts";
import { Machine } from "@fleetfrog/protocol/domain/fleet";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { SharedRecord } from "@fleetfrog/protocol/domain/sharedArchive";

import {
  ActionEvents,
  ActionForm,
  formMessages,
  ready,
  submission,
} from "../actions/ActionForm.ts";
import { StartBatch, startBatch } from "../actions/StartBatch.ts";
import { chooseMachine, onlyMachine } from "./chooseMachine.ts";
import { folderName } from "./RestoreArchiveDialog.ts";
import { savedCopy } from "./savedCopy.ts";

const Message = UiSchema.TaggedEnum({
  ...formMessages,
  ChoseMachine: { machineId: MachineId },
});

export const DeleteArchivesDialog = Html.component({
  name: "DeleteArchivesDialog",
  props: Schema.Struct({
    machines: Schema.Array(Machine),
    copies: Schema.NonEmptyArray(
      Schema.Struct({
        record: SharedRecord,
        sourceName: Schema.String,
        matchingCopy: Schema.Boolean,
        checkoutMachines: Schema.Array(Schema.String),
      }),
    ),
  }),
  model: Schema.Struct({ ...submission, machineId: Schema.NullOr(MachineId) }),
  message: Message,
  events: ActionEvents,
})
  .make({
    init: ({ props }) => ({ ...ready, machineId: onlyMachine(props.machines)?.id ?? null }),
    update: {
      ChoseMachine: ($, { machineId }) => $.evolve({ ...ready, machineId }),
      Closed: ($) => $.emit(ActionEvents.Closed()),
      Submitted: ($) => {
        const { machineId, pending } = $.model;

        return pending || machineId === null
          ? $.model
          : $.evolve({ pending: true, error: null }).run(
              startBatch({
                _tag: "Targeted",
                runs: Array.map($.props.copies, ({ record }) => ({
                  machineId,
                  request: { _tag: "DeleteArchive" as const, record },
                })),
              }),
            );
      },
      Started: ($, { batchId }) => $.emit(ActionEvents.Started({ batchId })),
      FailedToConfirm: ($, { error }) => $.evolve({ pending: false, error }),
    },
    view: (h, model) => {
      const { machines, copies } = h.props;
      const [first] = copies;
      const count = plural(copies.length, "copy", "copies");
      const chosen = machines.find(({ id }) => id === model.machineId);

      return ActionForm(h, {
        ...model,
        title:
          copies.length === 1
            ? `Permanently delete ${folderName(first.record.originalPath)} from the shared archive?`
            : `Permanently delete ${count} from the shared archive?`,
        tone: "danger",
        label: `Delete ${count}`,
        disabled: !chosen,
        onClose: Message.Closed(),
        onSubmit: Message.Submitted(),
        body: [
          h.p("This skips the Trash. You can't undo it."),
          h.ul.class("divide-y divide-line rounded-md border border-line bg-canvas px-3").children(
            copies.map(({ record, sourceName, matchingCopy, checkoutMachines }) =>
              h.li
                .key(record.id)
                .class("space-y-0.5 py-3")
                .children(
                  h.p
                    .class("font-medium wrap-anywhere")
                    .children(`${folderName(record.originalPath)} from ${sourceName}`),
                  h.p
                    .class("font-mono text-xs break-all text-ink-muted")
                    .children(record.originalPath),
                  savedCopy(h, { ...record, matchingCopy, checkoutMachines }),
                ),
            ),
          ),
          machines.length > 1 &&
            chooseMachine(h, {
              label: "Delete using",
              machines,
              chosen: chosen?.id ?? null,
              onChoose: (machineId) => Message.ChoseMachine({ machineId }),
            }),
        ],
      });
    },
  })
  .pipe(Component.provide(StartBatch.layer));
