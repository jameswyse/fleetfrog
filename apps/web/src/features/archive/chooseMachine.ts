import { machineLabel } from "@fleetfrog/protocol/domain/fleet";
import { MachineId } from "@fleetfrog/protocol/domain/machine";

import type { Html } from "effect/ui/html";

import type { Machine } from "@fleetfrog/protocol/domain/fleet";

export function chooseMachine<M>(
  h: Html.H<M>,
  options: {
    readonly label: string;
    readonly machines: ReadonlyArray<Machine>;
    readonly chosen: MachineId | null;
    readonly disabled: boolean;
    readonly onChoose: (machineId: MachineId) => M;
  },
) {
  const { label, machines, chosen, disabled, onChoose } = options;

  return h.label.class("block space-y-2").children(
    h.span(label),
    h.select
      .class("block w-full rounded-md border border-line bg-canvas px-3 py-2 max-md:min-h-11")
      .value(chosen ?? "")
      .disabled(disabled)
      .on("change", ({ value }) => onChoose(MachineId.make(value)))
      .children(
        h.option.key("none").attrs({ value: "", disabled: "" }).children("Choose a machine"),
        machines.map((machine) =>
          h.option.key(machine.id).attr("value", machine.id).children(machineLabel(machine)),
        ),
      ),
  );
}
