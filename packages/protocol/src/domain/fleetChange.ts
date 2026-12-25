import { Equal, Schema, Stream } from "effect";

import { buildFleet, groupCheckouts } from "./buildFleet.ts";
import { Checkout } from "./checkout.ts";
import { Fleet, Machine } from "./fleet.ts";
import { PullRequestReading } from "./github.ts";
import { MachineId } from "./machine.ts";
import { RepositoryKey } from "./repositoryIdentity.ts";

import type { FleetMachine, FleetParts, GroupedCheckouts } from "./buildFleet.ts";

const {
  hubVersion,
  newerVersion,
  failedBackup,
  rejectedGithubOwners,
  tailscaleFailure,
  groups,
  polling,
  cleanup,
  automation,
} = Fleet.fields;

export const fleetViewHeader = "x-fleetfrog-view";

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
  automation,
  rejectedGithubOwners,
  tailscaleFailure,
  changedPullRequests: Schema.Array(PullRequestReading),
  removedPullRequests: Schema.Array(RepositoryKey),
  changedMachines: Schema.Array(MachineChange),
  removedMachines: Schema.Array(MachineId),
});
export type FleetChange = typeof FleetChange.Type;

type Known = Pick<FleetParts, "machines" | "pullRequests">;

const nothingKnown = (): Known => ({ machines: new Map(), pullRequests: new Map() });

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

function changeSince(before: Known, { machines, pullRequests, ...rest }: FleetParts): FleetChange {
  return {
    ...rest,
    changedMachines: [...machines].flatMap(([id, next]) =>
      machineChange(before.machines.get(id), next),
    ),
    removedMachines: [...before.machines.keys()].filter((id) => !machines.has(id)),
    changedPullRequests: [...pullRequests.values()].filter(
      (reading) => !Equal.equals(before.pullRequests.get(reading.key), reading),
    ),
    removedPullRequests: [...before.pullRequests.keys()].filter((key) => !pullRequests.has(key)),
  };
}

function withChange(
  before: Known,
  {
    changedMachines,
    removedMachines,
    changedPullRequests,
    removedPullRequests,
    ...rest
  }: FleetChange,
): FleetParts {
  const machines = new Map(before.machines);
  const pullRequests = new Map(before.pullRequests);

  for (const key of removedPullRequests) {
    pullRequests.delete(key);
  }

  for (const reading of changedPullRequests) {
    pullRequests.set(reading.key, reading);
  }

  for (const id of removedMachines) {
    machines.delete(id);
  }

  for (const { machine, changedCheckouts, removedPaths } of changedMachines) {
    const checkouts = new Map(before.machines.get(machine.id)?.checkouts);

    for (const path of removedPaths) {
      checkouts.delete(path);
    }

    for (const checkout of changedCheckouts) {
      checkouts.set(checkout.path, checkout);
    }

    machines.set(machine.id, { machine, checkouts });
  }

  return { ...rest, machines, pullRequests };
}

export const fleetChanges = Stream.mapAccum(nothingKnown, (before, next: FleetParts) => [
  next,
  [changeSince(before, next)],
]);

interface Shown {
  readonly known: Known;
  readonly grouped: GroupedCheckouts;
}

const nothingShown = (): Shown => ({
  known: nothingKnown(),
  grouped: { repositories: [], archive: [] },
});

const changesRepositories = ({
  changedMachines,
  removedMachines,
  changedPullRequests,
  removedPullRequests,
}: FleetChange) =>
  removedMachines.length + changedPullRequests.length + removedPullRequests.length > 0 ||
  changedMachines.some(
    ({ changedCheckouts, removedPaths }) => changedCheckouts.length > 0 || removedPaths.length > 0,
  );

export const fleetsFrom = Stream.mapAccum(nothingShown, (shown, change: FleetChange) => {
  const parts = withChange(shown.known, change);
  const grouped = changesRepositories(change) ? groupCheckouts(parts) : shown.grouped;

  return [{ known: parts, grouped }, [buildFleet(parts, grouped)]];
});
