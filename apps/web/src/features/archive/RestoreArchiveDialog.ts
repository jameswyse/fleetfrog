import { Schema } from "effect";
import { Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { expandHome } from "@fleetfrog/protocol/domain/cloneDestination";
import { Machine, machineLabel } from "@fleetfrog/protocol/domain/fleet";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { SharedArchiveEntry } from "@fleetfrog/protocol/domain/sharedArchive";

import {
  ActionEvents,
  ActionForm,
  formMessages,
  ready,
  submission,
} from "../actions/ActionForm.ts";
import { StartBatch, startBatch } from "../actions/StartBatch.ts";
import { chooseMachine, onlyMachine } from "./chooseMachine.ts";
import { reviewFiles } from "./SharedArchive.ts";

export function folderName(path: string) {
  return path.replace(/\/+$/u, "").split("/").at(-1) ?? path;
}

function suggestedPath(machine: Machine | undefined, name: string) {
  const root = machine?.discoveryRoots[0];

  return machine && root
    ? `${expandHome(root.path, machine.info.homeDirectory).replace(/\/$/u, "")}/${name}`
    : "";
}

const Message = UiSchema.TaggedEnum({
  ...formMessages,
  ChoseMachine: { machineId: MachineId },
  ChangedPath: { path: Schema.String },
});

export const RestoreArchiveDialog = Html.component({
  name: "RestoreArchiveDialog",
  props: Schema.Struct({
    entry: SharedArchiveEntry,
    machines: Schema.Array(Machine),
  }),
  model: Schema.Struct({
    ...submission,
    machineId: Schema.NullOr(MachineId),
    path: Schema.String,
  }),
  message: Message,
  events: ActionEvents,
})
  .make({
    init: ({ props }) => {
      const machine = onlyMachine(props.machines);

      return {
        ...ready,
        machineId: machine?.id ?? null,
        path: suggestedPath(machine, folderName(props.entry.record.originalPath)),
      };
    },
    update: {
      ChoseMachine: ($, { machineId }) =>
        $.evolve({
          ...ready,
          machineId,
          path: suggestedPath(
            $.props.machines.find(({ id }) => id === machineId),
            folderName($.model.path || $.props.entry.record.originalPath),
          ),
        }),
      ChangedPath: ($, { path }) => $.evolve({ path }),
      Closed: ($) => $.emit(ActionEvents.Closed()),
      Submitted: ($) => {
        const { machineId, path, pending } = $.model;

        return pending || machineId === null || path === ""
          ? $.model
          : $.evolve({ pending: true, error: null }).run(
              startBatch({
                _tag: "Targeted",
                runs: [
                  {
                    machineId,
                    request: { _tag: "RestoreArchive", path, record: $.props.entry.record },
                  },
                ],
              }),
            );
      },
      Started: ($, { batchId }) => $.emit(ActionEvents.Started({ batchId })),
      FailedToConfirm: ($, { error }) => $.evolve({ pending: false, error }),
    },
    view: (h, model) => {
      const { entry, machines } = h.props;
      const machine = machines.find(({ id }) => id === model.machineId);
      const only = onlyMachine(machines);

      return ActionForm(h, {
        ...model,
        title:
          only === undefined
            ? `Restore ${folderName(entry.record.originalPath)}?`
            : `Restore on ${machineLabel(only)}?`,
        label: "Restore copy",
        disabled: !machine || model.path === "",
        onClose: Message.Closed(),
        onSubmit: Message.Submitted(),
        body: [
          h.p
            .class("wrap-anywhere")
            .children("From ", entry.record.originalPath, ` on ${entry.sourceName}`),
          only === undefined &&
            chooseMachine(h, {
              label: "Restore on",
              machines,
              chosen: machine?.id ?? null,
              onChoose: (machineId) => Message.ChoseMachine({ machineId }),
            }),
          machine &&
            h.label.class("block space-y-2").children(
              h.span("New folder"),
              h.input
                .class("block w-full rounded-md border border-line bg-canvas px-3 py-2 font-mono")
                .value(model.path)
                .on("input", ({ value }) => Message.ChangedPath({ path: value })),
            ),
          machine &&
            h.p(
              "Choose a new name directly inside a repo folder. The shared archive stays in place.",
            ),
          reviewFiles(h, entry.record.review, "restore"),
        ],
      });
    },
  })
  .pipe(Component.provide(StartBatch.layer));
