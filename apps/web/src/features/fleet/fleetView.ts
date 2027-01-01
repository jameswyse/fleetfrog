import { DateTime, Schema } from "effect";

import { diskShare, isDiskPast, nearlyFullDisk, shownDisk } from "@fleetfrog/protocol/domain/disk";
import {
  machineLabel,
  type Fleet,
  type Machine,
  type MachineCheckout,
} from "@fleetfrog/protocol/domain/fleet";
import {
  machineRepositoryTotals,
  type RepositoryTotals,
} from "@fleetfrog/protocol/domain/repositoryTotals";
import { usageShares } from "@fleetfrog/protocol/domain/usageShares";

import {
  overviewSections,
  searchedItems,
  type GroupSelection,
  type OverviewSection,
} from "../overview/overviewSections.ts";
import { costRank } from "../usage/recentCosts.ts";
import { describeAgentUpdate, type AgentUpdateNote } from "./AgentUpdate.ts";
import { valuesOf } from "./readingSeries.ts";
import { shortHardwareName, shortProcessorName } from "./systemFormat.ts";
import { endingKey, type EndingKey } from "./tailscaleKey.ts";

import type { ActiveAlert } from "@fleetfrog/protocol/domain/alert";
import type { Disk } from "@fleetfrog/protocol/domain/disk";
import type { NetworkSpeed } from "@fleetfrog/protocol/domain/machine";
import type { ChartedMetric, FleetColumn, FleetView } from "@fleetfrog/protocol/domain/preferences";

import type { RecentCosts } from "../usage/recentCosts.ts";

export const MachineFilter = Schema.Literals(["online", "offline", "attention"]);
export type MachineFilter = typeof MachineFilter.Type;

interface MachineReadings {
  readonly cpu: number | null;
  readonly memory: number | null;
  readonly disk: number | null;
  readonly diskName: string | null;
  readonly diskNearlyFull: boolean;
  readonly nearlyFullDisks: ReadonlyArray<Disk>;
  readonly network: NetworkSpeed | null;
  readonly temperature: number | null;
}

export interface DescribedMachine extends MachineReadings {
  readonly machine: Machine;
  readonly name: string;
  readonly groupId: Machine["groupId"];
  readonly hardware: string | null;
  readonly online: boolean;
  readonly repositories: RepositoryTotals;
  readonly agentUpdate: AgentUpdateNote | null;
  readonly endingKey: EndingKey | null;
}

export interface FleetMachine extends DescribedMachine {
  readonly alerts: ReadonlyArray<ActiveAlert>;
}

interface FleetSnapshot {
  readonly fleet: Fleet;
  readonly receivedAt: DateTime.Utc;
}

export type FleetSection = OverviewSection<FleetMachine>;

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

export function machineReadings(machine: Machine): MachineReadings {
  const { info, usage, diskFigure } = machine;
  const current = currentUsage(machine);
  const shares = current && usageShares(current, info.system);
  const shown = usage && shownDisk(usage.disks, diskFigure);

  return {
    cpu: shares?.cpu ?? null,
    memory: shares?.memory ?? null,
    disk: shown && diskShare(shown),
    diskName: shown?.name ?? null,
    diskNearlyFull: current !== null && shown !== null && isDiskPast(nearlyFullDisk.starts, shown),
    nearlyFullDisks: current?.disks.filter((disk) => isDiskPast(nearlyFullDisk.starts, disk)) ?? [],
    network: current?.networkSpeed ?? null,
    temperature: current?.cpuCelsius ?? null,
  };
}

function describe(
  { fleet, receivedAt }: FleetSnapshot,
  machine: Machine,
  copies: ReadonlyArray<MachineCheckout>,
): DescribedMachine {
  const { info } = machine;
  const readings = machineReadings(machine);

  const repositories =
    machine.repositoryTotals ?? machineRepositoryTotals(copies.map(({ checkout }) => checkout));

  return {
    machine,
    name: machineLabel(machine),
    groupId: machine.groupId,
    hardware: info.system && shortHardwareName(info.system),
    online: machine.connection._tag === "Online",
    ...readings,
    repositories,
    agentUpdate: describeAgentUpdate(machine, fleet),
    endingKey: endingKey(machine, receivedAt),
  };
}

function copiesByMachine(fleet: Fleet) {
  return Map.groupBy(
    fleet.repositories.flatMap(({ checkouts }) => checkouts),
    ({ machineId }) => machineId,
  );
}

export function describeFleet(
  snapshot: FleetSnapshot,
  alerts: ReadonlyArray<ActiveAlert>,
): ReadonlyArray<FleetMachine> {
  const copies = copiesByMachine(snapshot.fleet);
  const alertsByMachine = Map.groupBy(alerts, ({ machineId }) => machineId);

  return snapshot.fleet.machines.map((machine) => ({
    ...describe(snapshot, machine, copies.get(machine.id) ?? []),
    alerts: alertsByMachine.get(machine.id) ?? [],
  }));
}

export const describeMachine = (snapshot: FleetSnapshot, machine: Machine) =>
  describe(snapshot, machine, copiesByMachine(snapshot.fleet).get(machine.id) ?? []);

function passesFilter({ online, alerts }: FleetMachine, filter: MachineFilter) {
  switch (filter) {
    case "online":
      return online;
    case "offline":
      return !online;
    case "attention":
      return alerts.length > 0;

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
    (!filters.includes("attention") || machine.alerts.length > 0)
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
    case "uptime":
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
