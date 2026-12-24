import { Equal, Schema, Stream } from "effect";

import { buildFleet, groupCheckouts } from "./buildFleet.ts";
import { Checkout } from "./checkout.ts";
import { Fleet, Machine } from "./fleet.ts";
import { MachineId } from "./machine.ts";

import type { FleetMachine, FleetParts, GroupedCheckouts } from "./buildFleet.ts";

const { hubVersion, newerVersion, failedBackup, groups, polling, cleanup } = Fleet.fields;

const MachineChange = Schema.Struct({
  machine: Machine,
  changedCheckouts: Schema.Array(Checkout),
  removedPaths: Schema.Array(Schema.String),
});
type MachineChange = typeof MachineChange.Type;

export const FleetChange = Schema.Struct({
  hubVersion,
  newerVersion,
  failedBackup,
  groups,
  polling,
  cleanup,
  changedMachines: Schema.Array(MachineChange),
  removedMachines: Schema.Array(MachineId),
});
export type FleetChange = typeof FleetChange.Type;

type Machines = FleetParts["machines"];

const noMachines = (): Machines => new Map();

function machineChange(
  before: FleetMachine | undefined,
  { machine, checkouts }: FleetMachine,
): ReadonlyArray<MachineChange> {
  const known = before?.checkouts ?? new Map<string, Checkout>();
  const sameCheckouts = known === checkouts;

  const changedCheckouts = sameCheckouts
    ? []
    : [...checkouts.values()].filter(
        (checkout) => !Equal.equals(known.get(checkout.path), checkout),
      );

  const removedPaths = sameCheckouts
    ? []
    : [...known.keys()].filter((path) => !checkouts.has(path));

  return changedCheckouts.length === 0 &&
    removedPaths.length === 0 &&
    Equal.equals(before?.machine, machine)
    ? []
    : [{ machine, changedCheckouts, removedPaths }];
}

function changeSince(before: Machines, { machines, ...rest }: FleetParts): FleetChange {
  return {
    ...rest,
    changedMachines: [...machines].flatMap(([id, next]) => machineChange(before.get(id), next)),
    removedMachines: [...before.keys()].filter((id) => !machines.has(id)),
  };
}

function withChange(
  before: Machines,
  { changedMachines, removedMachines, ...rest }: FleetChange,
): FleetParts {
  const machines = new Map(before);

  for (const id of removedMachines) {
    machines.delete(id);
  }

  for (const { machine, changedCheckouts, removedPaths } of changedMachines) {
    const checkouts = new Map(before.get(machine.id)?.checkouts);

    for (const path of removedPaths) {
      checkouts.delete(path);
    }

    for (const checkout of changedCheckouts) {
      checkouts.set(checkout.path, checkout);
    }

    machines.set(machine.id, { machine, checkouts });
  }

  return { ...rest, machines };
}

export const fleetChanges = Stream.mapAccum(noMachines, (before, next: FleetParts) => [
  next.machines,
  [changeSince(before, next)],
]);

interface Shown {
  readonly machines: Machines;
  readonly grouped: GroupedCheckouts;
}

const nothingShown = (): Shown => ({
  machines: noMachines(),
  grouped: { repositories: [], archive: [] },
});

const changesCheckouts = ({ changedMachines, removedMachines }: FleetChange) =>
  removedMachines.length > 0 ||
  changedMachines.some(
    ({ changedCheckouts, removedPaths }) => changedCheckouts.length > 0 || removedPaths.length > 0,
  );

export const fleetsFrom = Stream.mapAccum(nothingShown, (shown, change: FleetChange) => {
  const parts = withChange(shown.machines, change);
  const grouped = changesCheckouts(change) ? groupCheckouts(parts.machines) : shown.grouped;

  return [{ machines: parts.machines, grouped }, [buildFleet(parts, grouped)]];
});
