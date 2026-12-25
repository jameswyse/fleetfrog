import { Schema } from "effect";

import { Select } from "#/ui/Select.ts";
import { DiskFigure } from "@fleetfrog/protocol/domain/disk";

import { diskLabel } from "./diskNames.ts";

import type { Html } from "effect/ui/html";

import type { Disk } from "@fleetfrog/protocol/domain/disk";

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

export function MachineDiskSelect<M>(
  h: Html.H<M>,
  options: {
    readonly id: string;
    readonly disks: ReadonlyArray<Disk>;
    readonly figure: DiskFigure;
    readonly disabled: boolean;
    readonly onChoose: (figure: DiskFigure) => M;
  },
) {
  const choices = choicesFor(options.disks);
  const current = choices.find((choice) => sameFigure(choice.figure, options.figure));

  return Select(h, {
    className: "w-64 max-w-full",
    element: h.select
      .attrs({ id: options.id })
      .value(current?.value ?? "all")
      .disabled(options.disabled)
      .on("change", ({ value }) =>
        options.onChoose(choices.find((choice) => choice.value === value)?.figure ?? allDisks),
      ),
    children: choices.map(({ value, label }) =>
      h.option.key(value).attr("value", value).children(label),
    ),
  });
}
