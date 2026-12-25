import { DateTime, Schema } from "effect";

import { diskShare, shownDisk } from "@fleetfrog/protocol/domain/disk";
import { machineLabel, type Fleet, type Machine } from "@fleetfrog/protocol/domain/fleet";
import { usageShares } from "@fleetfrog/protocol/domain/usageShares";

import {
  overviewSections,
  searchedItems,
  type GroupSelection,
  type OverviewSection,
} from "../overview/overviewSections.ts";
import { summariseCell, type CellSummary } from "../repositories/cellSummary.ts";
import { repositoryTotals, type RepositoryTotals } from "../repositories/repositoryTotals.ts";
import { costRank } from "../usage/recentCosts.ts";
import { describeAgentUpdate, type AgentUpdateNote } from "./AgentUpdate.ts";
import { valuesOf, type ChartedMetric } from "./readingSeries.ts";
import { shortHardwareName, shortProcessorName } from "./systemFormat.ts";
import { endingKey, type EndingKey } from "./tailscaleKey.ts";

import type { Disk } from "@fleetfrog/protocol/domain/disk";
import type { NetworkSpeed } from "@fleetfrog/protocol/domain/machine";
import type { FleetColumn, FleetView } from "@fleetfrog/protocol/domain/preferences";

import type { RecentCosts } from "../usage/recentCosts.ts";

export const MachineFilter = Schema.Literals(["online", "offline", "attention"]);
export type MachineFilter = typeof MachineFilter.Type;

export const isNearlyFull = (share: number | null) => share !== null && share >= 0.9;

interface CurrentReadings {
  readonly cpu: number | null;
  readonly memory: number | null;
  readonly disk: number | null;
  readonly diskName: string | null;
  readonly nearlyFullDisks: ReadonlyArray<Disk>;
  readonly network: NetworkSpeed | null;
  readonly temperature: number | null;
}

export interface FleetMachine extends CurrentReadings {
  readonly machine: Machine;
  readonly name: string;
  readonly groupId: Machine["groupId"];
  readonly hardware: string | null;
  readonly online: boolean;
  readonly repositories: RepositoryTotals;
  readonly agentUpdate: AgentUpdateNote | null;
  readonly endingKey: EndingKey | null;
  readonly needsAttention: boolean;
}

interface FleetSnapshot {
  readonly fleet: Fleet;
  readonly receivedAt: DateTime.Utc;
}

export type FleetSection = OverviewSection<FleetMachine>;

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

export const currentUsage = ({ connection, usage }: Machine) =>
  connection._tag === "Online" ? usage : null;

export function currentValues(machine: Machine, metric: ChartedMetric) {
  const usage = currentUsage(machine);

  if (usage === null) {
    return [];
  }

  const { networkSpeed: network = null, cpuCelsius = null } = usage;

  return valuesOf({ ...usageShares(usage, machine.info.system), network, cpuCelsius }, metric);
}

export function currentReadings(machine: Machine): CurrentReadings {
  const { info, diskFigure } = machine;
  const current = currentUsage(machine);
  const shares = current && usageShares(current, info.system);
  const shown = current && shownDisk(current.disks, diskFigure);

  return {
    cpu: shares?.cpu ?? null,
    memory: shares?.memory ?? null,
    disk: shown && diskShare(shown),
    diskName: shown?.name ?? null,
    nearlyFullDisks: current?.disks.filter((disk) => isNearlyFull(diskShare(disk))) ?? [],
    network: current?.networkSpeed ?? null,
    temperature: current?.cpuCelsius ?? null,
  };
}

function describe(
  { fleet, receivedAt }: FleetSnapshot,
  machine: Machine,
  cells: ReadonlyArray<CellSummary>,
): FleetMachine {
  const { info } = machine;
  const readings = currentReadings(machine);
  const repositories = repositoryTotals(cells.map((cell) => [cell]));
  const key = endingKey(machine, receivedAt);
  const agentUpdate = describeAgentUpdate(machine, fleet);

  return {
    machine,
    name: machineLabel(machine),
    groupId: machine.groupId,
    hardware: info.system && shortHardwareName(info.system),
    online: machine.connection._tag === "Online",
    ...readings,
    repositories,
    agentUpdate,
    endingKey: key,
    needsAttention:
      key !== null ||
      readings.nearlyFullDisks.length > 0 ||
      repositories.problems > 0 ||
      agentUpdate?.tone === "danger",
  };
}

export function describeFleet(snapshot: FleetSnapshot) {
  const cells = cellsByMachine(snapshot.fleet);

  return snapshot.fleet.machines.map((machine) =>
    describe(snapshot, machine, cells.get(machine.id) ?? []),
  );
}

export const describeMachine = (snapshot: FleetSnapshot, machine: Machine) =>
  describe(snapshot, machine, cellsByMachine(snapshot.fleet).get(machine.id) ?? []);

function passesFilter({ online, needsAttention }: FleetMachine, filter: MachineFilter) {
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

const searchedWords = ({ machine: { info } }: FleetMachine) => [
  info.hostname,
  info.system && shortProcessorName(info.system.cpu.model),
  info.system?.model?.name,
  info.system?.os,
];

function uptimeRank({ machine }: FleetMachine) {
  const { system } = machine.info;

  return system === null ? null : -DateTime.toEpochMillis(system.bootedAt);
}

function networkRank({ network }: FleetMachine) {
  return network && network.receivedBytesPerSecond + network.sentBytesPerSecond;
}

function sortValue(machine: FleetMachine, by: FleetColumn, costs: RecentCosts | null) {
  switch (by) {
    case "status":
      return machine.online ? uptimeRank(machine) : null;
    case "repositories":
      return machine.machine.features.repositories ? machine.repositories.total : null;
    case "cpu":
    case "memory":
    case "disk":
    case "temperature":
      return machine[by];
    case "network":
      return networkRank(machine);
    case "cost":
      return machine.machine.features.sessions ? costRank(costs, machine.machine.id) : null;

    default: {
      const _exhaustive: never = by;

      return _exhaustive;
    }
  }
}

export function countPassing(
  { groups }: Fleet,
  machines: ReadonlyArray<FleetMachine>,
  options: { readonly selection: GroupSelection; readonly search: string },
) {
  const searched = searchedItems(groups, machines, { ...options, words: searchedWords });

  return (filter: MachineFilter) =>
    searched.filter((machine) => passesFilter(machine, filter)).length;
}

export function fleetSections(
  fleet: Fleet,
  machines: ReadonlyArray<FleetMachine>,
  options: {
    readonly selection: GroupSelection;
    readonly search: string;
    readonly filters: ReadonlyArray<MachineFilter>;
    readonly view: Pick<FleetView, "sort" | "grouped" | "hideEmptyGroups">;
    readonly costs: RecentCosts | null;
  },
): ReadonlyArray<FleetSection> {
  const { selection, search, filters, view, costs } = options;

  return overviewSections(fleet.groups, machines, {
    selection,
    search,
    words: searchedWords,
    passes: filters.length === 0 ? null : (machine) => passesFilters(machine, filters),
    view,
    sortValue: (machine, by: FleetColumn) => sortValue(machine, by, costs),
  });
}
