import { AppRoute } from "#/app/routes.ts";
import { RelativeTime } from "#/ui/RelativeTime.ts";
import { diskShare } from "@fleetfrog/protocol/domain/disk";

import {
  besideStackedName,
  detailNote,
  emptyOverviewCell,
  overviewCell,
  OverviewRow,
  stackedNameCell,
  type OverviewColumn,
  type RowMenu,
} from "../overview/OverviewTable.ts";
import { RepositoryTallies } from "../repositories/RepositoryTallies.ts";
import { CostCell } from "../usage/CostCell.ts";
import { diskLabel } from "./diskNames.ts";
import { isNearlyFull } from "./fleetView.ts";
import { LiveReadingCell } from "./LiveReadingCell.ts";
import { machineIdentity } from "./machineIdentity.ts";
import { OnlineUptime } from "./OnlineUptime.ts";
import { MachineReadingCell } from "./ReadingCell.ts";
import { readingIcons, readingLabels } from "./readingLabels.ts";
import { statusLabel } from "./statusLabel.ts";
import { percent } from "./systemFormat.ts";

import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";

import type { Hub } from "#/rpc/Hub.ts";
import type { Machine } from "@fleetfrog/protocol/domain/fleet";
import type { MachineFeature } from "@fleetfrog/protocol/domain/machineFeature";
import type { ChartedMetric, FleetColumn } from "@fleetfrog/protocol/domain/preferences";

import type { RecentCosts } from "../usage/recentCosts.ts";
import type { FleetMachine } from "./fleetView.ts";

interface MachineColumn extends OverviewColumn<FleetColumn> {
  readonly feature?: MachineFeature;
}

export const machineColumns = [
  { column: "status", label: "Status" },
  { column: "cpu", label: readingLabels.cpu, icon: readingIcons.cpu },
  { column: "memory", label: readingLabels.memory, icon: readingIcons.memory },
  { column: "disk", label: readingLabels.disk, icon: readingIcons.disk },
  { column: "network", label: readingLabels.network, icon: readingIcons.network },
  {
    column: "temperature",
    label: "Temperature",
    heading: "Temp",
    icon: readingIcons.temperature,
  },
  { column: "repositories", label: "Repos", feature: "repositories" },
  { column: "cost", label: "Cost", feature: "sessions" },
] as const satisfies ReadonlyArray<MachineColumn>;

export function hasColumn({ features }: Machine, { feature }: MachineColumn) {
  return feature === undefined || features[feature];
}

const listed = new Intl.ListFormat(undefined, { type: "conjunction" });

function nearlyFullNote({ machine, diskName, nearlyFullDisks }: FleetMachine) {
  const unnamed = nearlyFullDisks.filter((disk) => disk.name !== diskName);
  const [disk, ...others] = unnamed;

  if (disk === undefined || machine.usage?.disks.length === 1) {
    return null;
  }

  return others.length === 0
    ? `${diskLabel(disk)} is ${percent.format(diskShare(disk) ?? 0)} full`
    : `${listed.format(unnamed.map(diskLabel))} are nearly full`;
}

function statusCell<M>(h: Html.H<M>, { machine, online }: FleetMachine, compact: boolean) {
  const { connection } = machine;
  const { system } = machine.info;

  return h.span
    .key("status")
    .class(overviewCell + besideStackedName + "col-span-2 @max-machines:text-end")
    .children(
      statusLabel(h, {
        running: online,
        className: "@max-machines:justify-end",
        children: online ? "Online" : "Offline",
      }),
      h.span
        .class(detailNote(compact) + "@machines:ps-4")
        .children(
          connection._tag === "Online"
            ? system !== null && [
                "Up ",
                OnlineUptime(h, { key: machine.id, props: { bootedAt: system.bootedAt } }),
              ]
            : connection.lastSeenAt === null
              ? "Never connected"
              : RelativeTime(h, { key: machine.id, props: { at: connection.lastSeenAt } }),
        ),
    );
}

function tallyCell(compact: boolean) {
  return (
    overviewCell +
    "col-span-6 @max-machines:flex @max-machines:flex-wrap @max-machines:gap-x-4 " +
    (compact ? "@machines:flex @machines:flex-wrap @machines:items-center @machines:gap-x-3" : "")
  );
}

export function machineRow<M>(
  h: Html.H<M>,
  machine: FleetMachine,
  {
    compact,
    live,
    columns,
    costs,
    menu,
  }: {
    readonly compact: boolean;
    readonly live: boolean;
    readonly columns: ReadonlyArray<MachineColumn>;
    readonly costs: RecentCosts | null;
    readonly menu: RowMenu<M>;
  },
) {
  const { id } = machine.machine;
  const marksStatus = columns.every(({ column }) => column !== "status");

  const liveCell = (reading: ChartedMetric) =>
    LiveReadingCell(h, {
      key: `${reading}-${id}`,
      props: { machine: machine.machine, reading, compact, live },
    });

  const cells = {
    status: () => statusCell(h, machine, compact),
    cpu: () => liveCell("cpu"),
    memory: () => liveCell("memory"),
    disk: () =>
      MachineReadingCell(h, {
        machine: machine.machine,
        reading: "disk",
        share: machine.disk,
        compact,
        problem: isNearlyFull(machine.disk),
        keepsAmount: machine.diskName !== null,
        warning: nearlyFullNote(machine),
      }),
    network: () => liveCell("network"),
    temperature: () => liveCell("temperature"),
    repositories: () => RepositoryTallies(h, machine.repositories, tallyCell(compact)),
    cost: () => CostCell(h, { costs, id, compact }),
  } satisfies Record<FleetColumn, () => View.Content<M, Hub>>;

  return OverviewRow(h, {
    id,
    href: AppRoute.Machine.href({ params: { machineId: id } }),
    label: machine.name,
    describedBy: "machine-note-" + id,
    menu,
    compact,
    identity: h.span
      .class(stackedNameCell + (marksStatus ? "col-span-6" : "col-span-4"))
      .children(machineIdentity(h, machine, { compact, marksStatus })),
    cells: columns.map((column) =>
      hasColumn(machine.machine, column)
        ? cells[column.column]()
        : emptyOverviewCell(h, column.column),
    ),
  });
}
