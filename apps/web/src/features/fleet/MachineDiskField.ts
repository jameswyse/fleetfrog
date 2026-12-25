import { Effect, Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { Hub } from "#/rpc/Hub.ts";
import { save, SaveState } from "#/ui/SaveState.ts";
import { Select } from "#/ui/Select.ts";
import { Disk, DiskFigure } from "@fleetfrog/protocol/domain/disk";
import { MachineId } from "@fleetfrog/protocol/domain/machine";

import { diskLabel } from "./diskNames.ts";

const Message = UiSchema.TaggedEnum({
  Chose: { figure: DiskFigure },
  FinishedSave: { state: SaveState },
  ReceivedFigure: {},
});

class SetMachineDiskFigure extends Command.Service<SetMachineDiskFigure>()(
  "web/SetMachineDiskFigure",
  {
    args: { machineId: MachineId, figure: DiskFigure },
    success: SaveState,
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      Hub,
      (hub) => (update) => save(hub.write((client) => client.SetMachineDiskFigure(update))),
    ),
  );
}

const sameFigure = Schema.toEquivalence(DiskFigure);
const allDisks = DiskFigure.cases.AllDisks.make({});

const choicesFor = (disks: ReadonlyArray<Disk>) => [
  { value: "all", label: "All disks", figure: allDisks },
  { value: "fullest", label: "Fullest disk", figure: DiskFigure.cases.FullestDisk.make({}) },
  ...disks.map((disk) => ({
    value: "disk:" + disk.name,
    label: diskLabel(disk),
    figure: DiskFigure.cases.OneDisk.make({ name: disk.name }),
  })),
];

export const MachineDiskField = Html.component({
  name: "MachineDiskField",
  props: Schema.Struct({
    id: Schema.String,
    machineId: MachineId,
    disks: Schema.Array(Disk),
    figure: DiskFigure,
  }),
  model: Schema.Struct({ chosen: Schema.NullOr(DiskFigure) }),
  message: Message,
  events: SaveState,
})
  .make({
    init: () => ({ chosen: null }),
    onPropsChange: ({ figure }, previous) =>
      sameFigure(figure, previous.figure) ? undefined : Message.ReceivedFigure(),
    update: {
      Chose: ($, { figure }) =>
        $.evolve({ chosen: figure })
          .run(
            Command.map(
              SetMachineDiskFigure.make({ machineId: $.props.machineId, figure }),
              (state) => Message.FinishedSave({ state }),
            ),
          )
          .emit(SaveState.Saving()),
      FinishedSave: ($, { state }) =>
        $.evolve({ chosen: state._tag === "Failed" ? null : $.model.chosen }).emit(state),
      ReceivedFigure: ($) => $.evolve({ chosen: null }),
    },
    view: (h, { chosen }) => {
      const { id, disks, figure } = h.props;
      const choices = choicesFor(disks);
      const current = choices.find((choice) => sameFigure(choice.figure, chosen ?? figure));

      return Select(h, {
        className: "w-64 max-w-full",
        element: h.select
          .attrs({ id, "aria-describedby": id + "-description" })
          .value(current?.value ?? "all")
          .disabled(h.isRunning(SetMachineDiskFigure))
          .on("change", ({ value }) =>
            Message.Chose({
              figure: choices.find((choice) => choice.value === value)?.figure ?? allDisks,
            }),
          ),
        children: choices.map(({ value, label }) =>
          h.option.key(value).attr("value", value).children(label),
        ),
      });
    },
  })
  .pipe(Component.provide(SetMachineDiskFigure.layer));
