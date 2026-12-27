import { TriangleAlert } from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { Icon } from "#/ui/Icon.ts";
import { RelativeTime } from "#/ui/RelativeTime.ts";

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
import { isNearlyFull } from "./fleetView.ts";
import { LiveReadingCell } from "./LiveReadingCell.ts";
import { machineIdentity } from "./machineIdentity.ts";
import { describeNearlyFullDisk, homeDiskHref } from "./nearlyFullDisk.ts";
import { OnlineUptime } from "./OnlineUptime.ts";
import { MachineReadingCell } from "./ReadingCell.ts";
import { readingIcons, readingLabels } from "./readingLabels.ts";
import { isActive } from "./sandboxGroup.ts";
import { isSandboxColumn } from "./sandboxRow.ts";
import { statusLabel } from "./statusLabel.ts";

import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";

import type { Hub } from "#/rpc/Hub.ts";
import type { Machine } from "@fleetfrog/protocol/domain/fleet";
import type { MachineFeature } from "@fleetfrog/protocol/domain/machineFeature";
import type { ChartedMetric, FleetColumn } from "@fleetfrog/protocol/domain/preferences";
import type { CloudSandboxesStatus } from "@fleetfrog/protocol/domain/sandbox";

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

export function offeredMachineColumns(
  machines: ReadonlyArray<Machine>,
  owner: string | null,
  sandboxes: CloudSandboxesStatus | null,
) {
  const active = sandboxes !== null && isActive(sandboxes);

  return machineColumns.flatMap((column) =>
    (active && isSandboxColumn(column.column)) ||
    ((column.column !== "cost" || owner !== null) &&
      machines.some((machine) => hasColumn(machine, column)))
      ? [column.column]
      : [],
  );
}

function attentionNote<M>(h: Html.H<M>, item: FleetMachine) {
  if (!item.needsAttention) {
    return null;
  }

  const { machine, nearlyFullDisks, endingKey, agentUpdate } = item;
  const params = { machineId: machine.id };

  const link = (
    label: string,
    { href, tone }: { href?: string; tone?: "changes" | "danger" } = {},
  ) =>
    h.a
      .attr("href", href ?? AppRoute.Machine.href({ params, search: {} }))
      .class(
        "inline-flex min-h-8 min-w-0 items-center gap-1.5 rounded py-1 wrap-anywhere text-[0.8125rem] font-medium hover:underline pointer-coarse:min-h-11",
        tone === "changes" ? "text-changes" : "text-danger",
      )
      .children(
        Icon(h, TriangleAlert, "size-3.5 shrink-0"),
        label,
        h.span.class("sr-only").children(` on ${item.name}`),
      );

  return h.div.class("flex flex-wrap gap-x-4").children(
    nearlyFullDisks.map((disk) =>
      link(
        describeNearlyFullDisk(disk, machine.usage?.disks.length ?? 1),
        disk.holdsHome ? { href: homeDiskHref(machine) } : {},
      ),
    ),
    endingKey &&
      link(endingKey.expired ? "Tailscale key expired" : "Tailscale key expires soon", {
        tone: endingKey.expired ? "danger" : "changes",
      }),
    agentUpdate?.tone === "danger" &&
      link(agentUpdate.label, {
        href: AppRoute.Machine.href({ params, search: { tab: "settings" } }),
      }),
  );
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
    fahrenheit,
    live,
    columns,
    costs,
    menu,
  }: {
    readonly compact: boolean;
    readonly fahrenheit: boolean;
    readonly live: boolean;
    readonly columns: ReadonlyArray<MachineColumn>;
    readonly costs: RecentCosts | null;
    readonly menu: RowMenu<M>;
  },
) {
  const { id } = machine.machine;

  const identity =
    machine.agentUpdate?.tone === "danger" ? { ...machine, agentUpdate: null } : machine;

  const marksStatus = columns.every(({ column }) => column !== "status");

  const liveCell = (reading: ChartedMetric) =>
    LiveReadingCell(h, {
      key: `${reading}-${id}`,
      props: { machine: machine.machine, reading, compact, live, fahrenheit },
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
    note: attentionNote(h, machine),
    describedBy: "machine-note-" + id,
    menu,
    compact,
    identity: h.span
      .class(stackedNameCell + (marksStatus ? "col-span-6" : "col-span-4"))
      .children(machineIdentity(h, identity, { compact, marksStatus })),
    cells: columns.map((column) =>
      hasColumn(machine.machine, column)
        ? cells[column.column]()
        : emptyOverviewCell(h, column.column),
    ),
  });
}
