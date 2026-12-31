import { Array as Arr } from "effect";

import type {
  ChosenT3Changes,
  PlannedT3Change,
  PlannedT3Project,
  T3ProjectsPlan,
} from "@fleetfrog/protocol/dashboard/t3ProjectUpdate";

type MachineChanges = PlannedT3Project["machines"][number];
type SelectableChange = Exclude<PlannedT3Change, { _tag: "FolderTaken" }>;

export function isSelectable(change: PlannedT3Change): change is SelectableChange {
  return change._tag !== "FolderTaken" && !(change._tag === "Archive" && change.unfinished);
}

const isTicked = ({ key, chosen }: SelectableChange, flipped: ReadonlySet<string>) =>
  chosen !== flipped.has(key);

export function needsProjectFirst(
  { changes }: MachineChanges,
  change: PlannedT3Change,
  flipped: ReadonlySet<string>,
) {
  return (
    change._tag === "Archive" &&
    changes.some(
      (other) => (other._tag === "Add" || other._tag === "Update") && !isTicked(other, flipped),
    )
  );
}

export function chosenOn(machine: MachineChanges, flipped: ReadonlySet<string>) {
  return machine.changes.filter(
    (change): change is SelectableChange =>
      isSelectable(change) &&
      isTicked(change, flipped) &&
      !needsProjectFirst(machine, change, flipped),
  );
}

export function flip(
  flipped: readonly string[],
  { changes, ticked }: { readonly changes: readonly PlannedT3Change[]; readonly ticked: boolean },
) {
  const selectable = changes.filter(isSelectable);
  const keys = new Set(selectable.map(({ key }) => key));

  return [
    ...flipped.filter((key) => !keys.has(key)),
    ...selectable.flatMap(({ key, chosen }) => (chosen === ticked ? [] : key)),
  ];
}

export function chosenChanges(plan: T3ProjectsPlan, flipped: ReadonlySet<string>) {
  return plan.machines.flatMap(({ machineId }): ChosenT3Changes | readonly [] => {
    const keys = plan.projects.flatMap(({ machines }) =>
      machines.flatMap((machine) =>
        machine.machineId === machineId ? chosenOn(machine, flipped).map(({ key }) => key) : [],
      ),
    );

    return Arr.isArrayNonEmpty(keys) ? { machineId, keys } : [];
  });
}
