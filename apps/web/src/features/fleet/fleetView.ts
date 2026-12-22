import { DateTime, Schema } from "effect";

import { machineLabel, type Fleet, type Machine } from "@fleetfrog/protocol/domain/fleet";
import { MachineGroupId, type MachineGroup } from "@fleetfrog/protocol/domain/machineGroup";
import { usageShares } from "@fleetfrog/protocol/domain/usageShares";

import { summariseCell, type CellSummary } from "../repositories/cellSummary.ts";
import { shortProcessorName } from "./systemFormat.ts";

import type { FleetSort, FleetView } from "@fleetfrog/protocol/domain/preferences";

export const MachineFilter = Schema.Literals(["online", "offline", "attention"]);
export type MachineFilter = typeof MachineFilter.Type;

export const ungrouped = "ungrouped";
export const ChosenGroup = Schema.Union([Schema.Literal(ungrouped), MachineGroupId]);
export type GroupSelection = typeof ChosenGroup.Type | null;

export interface GroupChoice {
  readonly selection: GroupSelection;
  readonly label: string;
  readonly count: number;
}

const nearlyFull = 0.9;

interface RepositoryTotals {
  readonly total: number;
  readonly problems: number;
  readonly uncommitted: number;
  readonly toPush: number;
  readonly toPull: number;
}

interface CurrentReadings {
  readonly cpu: number | null;
  readonly memory: number | null;
  readonly disk: number | null;
  readonly diskNearlyFull: boolean;
}

export interface FleetMachine extends CurrentReadings {
  readonly machine: Machine;
  readonly name: string;
  readonly processor: string | null;
  readonly online: boolean;
  readonly repositories: RepositoryTotals;
  readonly needsAttention: boolean;
}

export interface FleetSection {
  readonly group: MachineGroup | null;
  readonly machines: ReadonlyArray<FleetMachine>;
}

function cellsByMachine({ repositories }: Fleet) {
  return Map.groupBy(
    repositories.flatMap(({ checkouts }) =>
      [...Map.groupBy(checkouts, ({ machineId }) => machineId).values()].flatMap(
        (entries) => summariseCell(entries) ?? [],
      ),
    ),
    ({ primary }) => primary.machineId,
  );
}

function repositoryTotals(cells: ReadonlyArray<CellSummary>): RepositoryTotals {
  return {
    total: cells.length,
    problems: cells.filter(({ problem }) => problem !== null).length,
    uncommitted: cells.filter(({ changes }) => changes > 0).length,
    toPush: cells.filter(({ toPush }) => toPush).length,
    toPull: cells.filter(({ toPull }) => toPull).length,
  };
}

export function currentReadings({ connection, usage, info }: Machine): CurrentReadings {
  const shares =
    connection._tag === "Online" && usage !== null ? usageShares(usage, info.system) : null;

  const disk = shares?.disk ?? null;

  return {
    cpu: shares?.cpu ?? null,
    memory: shares?.memory ?? null,
    disk,
    diskNearlyFull: disk !== null && disk >= nearlyFull,
  };
}

function describe(machine: Machine, cells: ReadonlyArray<CellSummary>): FleetMachine {
  const { info } = machine;
  const readings = currentReadings(machine);
  const repositories = repositoryTotals(cells);

  return {
    machine,
    name: machineLabel(machine),
    processor: info.system && shortProcessorName(info.system.cpu.model),
    online: machine.connection._tag === "Online",
    ...readings,
    repositories,
    needsAttention:
      readings.diskNearlyFull || repositories.problems > 0 || machine.update?._tag === "Failed",
  };
}

export function describeFleet(fleet: Fleet) {
  const cells = cellsByMachine(fleet);

  return fleet.machines.map((machine) => describe(machine, cells.get(machine.id) ?? []));
}

export const describeMachine = (fleet: Fleet, machine: Machine) =>
  describe(machine, cellsByMachine(fleet).get(machine.id) ?? []);

export function passesFilter({ online, needsAttention }: FleetMachine, filter: MachineFilter) {
  switch (filter) {
    case "online":
      return online;
    case "offline":
      return !online;
    case "attention":
      return needsAttention;

    default: {
      const _exhaustive: never = filter;

      return _exhaustive;
    }
  }
}

function passesFilters(machine: FleetMachine, filters: ReadonlyArray<MachineFilter>) {
  const connections = filters.filter((filter) => filter !== "attention");

  return (
    (connections.length === 0 || connections.some((filter) => passesFilter(machine, filter))) &&
    (!filters.includes("attention") || machine.needsAttention)
  );
}

function matchesSearch(fleet: Fleet, { machine, name, processor }: FleetMachine, search: string) {
  const { info, groupId } = machine;

  return [
    name,
    info.hostname,
    fleet.groups.find(({ id }) => id === groupId)?.name,
    processor,
    info.system?.model?.name,
    info.system?.os,
  ].some((text) => text?.toLowerCase().includes(search));
}

function uptimeRank({ machine }: FleetMachine) {
  const { system } = machine.info;

  return system === null ? null : -DateTime.toEpochMillis(system.bootedAt);
}

function sortValue(machine: FleetMachine, by: Exclude<FleetSort["by"], "name">) {
  switch (by) {
    case "status":
      return machine.online ? uptimeRank(machine) : null;
    case "repositories":
      return machine.repositories.total;
    case "cpu":
    case "memory":
    case "disk":
      return machine[by];

    default: {
      const _exhaustive: never = by;

      return _exhaustive;
    }
  }
}

function compareMachines({ by, descending }: FleetSort) {
  const direction = descending ? -1 : 1;

  if (by === "name") {
    return (left: FleetMachine, right: FleetMachine) =>
      direction * left.name.localeCompare(right.name, undefined, { numeric: true });
  }

  return (left: FleetMachine, right: FleetMachine) => {
    const [a, b] = [sortValue(left, by), sortValue(right, by)];

    if (a === null || b === null) {
      return Number(a === null) - Number(b === null);
    }

    return direction * (a - b);
  };
}

const groupOf = (fleet: Fleet, { machine }: FleetMachine) =>
  fleet.groups.some(({ id }) => id === machine.groupId) ? machine.groupId : null;

export function groupChoices(
  fleet: Fleet,
  machines: ReadonlyArray<FleetMachine>,
  { hideEmptyGroups }: Pick<FleetView, "hideEmptyGroups">,
): ReadonlyArray<GroupChoice> {
  const groups = fleet.groups
    .map(({ id, name }) => ({
      selection: id,
      label: name,
      count: machines.filter((machine) => groupOf(fleet, machine) === id).length,
    }))
    .filter(({ count }) => count > 0 || !hideEmptyGroups);

  if (groups.length === 0) {
    return [];
  }

  const loose = machines.filter((machine) => groupOf(fleet, machine) === null).length;

  return [
    { selection: null, label: "All", count: machines.length },
    ...groups,
    ...(loose > 0
      ? [{ selection: ungrouped, label: "Other machines", count: loose } as const]
      : []),
  ];
}

export function fleetSections(
  fleet: Fleet,
  machines: ReadonlyArray<FleetMachine>,
  options: {
    readonly selection: GroupSelection;
    readonly search: string;
    readonly filters: ReadonlyArray<MachineFilter>;
    readonly sort: FleetSort | null;
    readonly grouped: boolean;
    readonly hideEmptyGroups: boolean;
  },
): ReadonlyArray<FleetSection> {
  const { selection, filters, sort, grouped, hideEmptyGroups } = options;
  const search = options.search.trim().toLowerCase();
  const narrowed = search !== "" || filters.length > 0;

  const chosen = (group: MachineGroupId | null) =>
    selection === null || selection === (group ?? ungrouped);

  const found = machines.filter(
    (machine) =>
      chosen(groupOf(fleet, machine)) &&
      passesFilters(machine, filters) &&
      matchesSearch(fleet, machine, search),
  );

  const sorted = sort === null ? found : found.toSorted(compareMachines(sort));

  if (!grouped || fleet.groups.length === 0) {
    return sorted.length === 0 ? [] : [{ group: null, machines: sorted }];
  }

  return [
    ...fleet.groups
      .filter(({ id }) => chosen(id))
      .map((group) => ({
        group,
        machines: sorted.filter((machine) => groupOf(fleet, machine) === group.id),
      }))
      .filter(({ machines: { length } }) => length > 0 || !(narrowed || hideEmptyGroups)),
    {
      group: null,
      machines: sorted.filter((machine) => groupOf(fleet, machine) === null),
    },
  ].filter(({ group, machines: { length } }) => group !== null || length > 0);
}
