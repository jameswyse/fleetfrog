import { Equal, Schema, Stream, Struct } from "effect";

import { buildFleet, groupCheckouts } from "./buildFleet.ts";
import { Checkout } from "./checkout.ts";
import { Fleet, Machine } from "./fleet.ts";
import { PullRequestReading } from "./github.ts";
import { MachineId } from "./machine.ts";
import { RepositoryKey } from "./repositoryIdentity.ts";

import type { FleetMachine, FleetParts, GroupedCheckouts } from "./buildFleet.ts";

const {
  hubVersion,
  hubCommit,
  newerVersion,
  failedBackup,
  rejectedGithubOwners,
  githubTokenExpiries,
  tailscaleFailure,
  groups,
  polling,
  cleanup,
  automation,
  prices,
} = Fleet.fields;

export const fleetViewHeader = "x-fleetfrog-view";

const DashboardCheckout = Checkout.mapFields((fields) => ({
  ...fields,
  github: Schema.NullOr(fields.github.members[0].mapFields(Struct.omit(["unmatchedPullRequests"]))),
}));

const MachineChange = Schema.Struct({
  machine: Machine,
  changedCheckouts: Schema.Array(DashboardCheckout),
  removedPaths: Schema.Array(Schema.String),
});
type MachineChange = typeof MachineChange.Type;

export const FleetChange = Schema.Struct({
  more: Schema.optionalKey(Schema.Literal(true)),
  hubVersion,
  hubCommit,
  newerVersion,
  failedBackup,
  groups,
  polling,
  cleanup,
  automation,
  prices,
  rejectedGithubOwners,
  githubTokenExpiries,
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

const copiesPerFrame = 500;

function* frames(change: FleetChange): Generator<FleetChange> {
  let batch: Array<MachineChange> = [];
  let remaining = copiesPerFrame;

  for (const entry of change.changedMachines) {
    const { changedCheckouts } = entry;
    let start = 0;

    while (changedCheckouts.length - start > remaining) {
      if (remaining > 0) {
        batch.push({
          machine: entry.machine,
          changedCheckouts: changedCheckouts.slice(start, start + remaining),
          removedPaths: [],
        });
      }

      yield {
        ...change,
        more: true,
        changedMachines: batch,
        removedMachines: [],
        changedPullRequests: [],
        removedPullRequests: [],
      };

      start += remaining;
      remaining = copiesPerFrame;
      batch = [];
    }

    batch.push(start === 0 ? entry : { ...entry, changedCheckouts: changedCheckouts.slice(start) });
    remaining -= changedCheckouts.length - start;
  }

  yield { ...change, changedMachines: batch };
}

export const batchFleetChanges = Stream.flatMap((change: FleetChange) =>
  Stream.fromIterable(frames(change), { chunkSize: 1 }),
);

interface Shown {
  readonly known: Known;
  readonly grouped: GroupedCheckouts | undefined;
}

const nothingShown = (): Shown => ({
  known: nothingKnown(),
  grouped: undefined,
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

  if (change.more) {
    return [{ known: parts, grouped: undefined }, []];
  }

  const grouped =
    shown.grouped === undefined || changesRepositories(change)
      ? groupCheckouts(parts)
      : shown.grouped;

  return [{ known: parts, grouped }, [buildFleet(parts, grouped)]];
});
