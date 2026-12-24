import { AppRoute } from "#/app/routes.ts";
import { MachineArt } from "#/ui/machineIcons/MachineIcon.ts";
import { RelativeTime } from "#/ui/RelativeTime.ts";
import { sharedElement } from "#/ui/sharedElement.ts";
import { diskShare } from "@fleetfrog/protocol/domain/disk";

import {
  detailNote,
  emptyOverviewCell,
  overviewCell,
  OverviewRow,
  type OverviewColumn,
} from "../overview/OverviewTable.ts";
import { RepositoryTallies } from "../repositories/RepositoryTallies.ts";
import { CostCell } from "../usage/CostCell.ts";
import { describeAgentUpdate } from "./AgentUpdate.ts";
import { isNearlyFull } from "./fleetView.ts";
import { LiveReadingCell } from "./LiveReadingCell.ts";
import { OnlineUptime } from "./OnlineUptime.ts";
import { ReadingCell } from "./ReadingCell.ts";
import { readingIcons, readingLabels } from "./readingLabels.ts";
import { percent } from "./systemFormat.ts";

import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";

import type { Hub } from "#/rpc/Hub.ts";
import type { Machine } from "@fleetfrog/protocol/domain/fleet";
import type { MachineFeature } from "@fleetfrog/protocol/domain/machineFeature";
import type { FleetColumn } from "@fleetfrog/protocol/domain/preferences";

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
    ? `${disk.name} is ${percent.format(diskShare(disk) ?? 0)} full`
    : `${listed.format(unnamed.map(({ name }) => name))} are nearly full`;
}

function statusCell<M>(h: Html.H<M>, { machine, online }: FleetMachine, compact: boolean) {
  const { connection } = machine;
  const { system } = machine.info;

  return h.span
    .key("status")
    .class(overviewCell + "col-span-2 @max-machines:text-end")
    .children(
      h.span
        .class(
          "flex items-center gap-2 font-medium whitespace-nowrap @max-machines:justify-end " +
            (online ? "text-clean" : "text-ink-muted"),
        )
        .children(
          h.span
            .attr("aria-hidden", "true")
            .class(
              "size-2 shrink-0 rounded-full " +
                (online ? "bg-clean" : "border-[1.5px] border-ink-muted"),
            ),
          online ? "Online" : "Offline",
        ),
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

const updateTones = { changes: "text-changes", sync: "text-sync", danger: "text-danger" };

function identity<M>(
  h: Html.H<M>,
  { machine, name, processor, online }: FleetMachine,
  { hubVersion, compact }: { hubVersion: string; compact: boolean },
) {
  const update = describeAgentUpdate(machine, hubVersion);

  return h.span
    .class(overviewCell + "col-span-4 flex items-center " + (compact ? "gap-3" : "gap-3.5"))
    .children(
      h.span
        .class("shared-element shrink-0")
        .onMount(sharedElement({ name: "machine-art-" + machine.id }))
        .children(
          MachineArt(h, {
            key: machine.id,
            machine,
            className:
              "drop-shadow-[0_2px_2px_rgb(0_0_0/0.16)] " +
              (compact ? "w-8 " : "w-11.25 ") +
              (online ? "" : "grayscale"),
          }),
        ),
      h.span
        .class(
          "min-w-0 " + (compact ? "@machines:flex @machines:items-baseline @machines:gap-3" : ""),
        )
        .children(
          h.span
            .onMount(sharedElement({ name: "machine-name-" + machine.id }))
            .class(
              "shared-element block w-fit max-w-full truncate leading-snug font-semibold group-hover:text-accent-text " +
                (compact ? "text-[0.9375rem] " : "text-base ") +
                (online ? "text-ink" : "text-ink-muted"),
            )
            .children(name),
          h.span
            .attr("id", "machine-note-" + machine.id)
            .class(
              update === null
                ? detailNote(compact)
                : "block truncate text-[0.8125rem] leading-snug font-medium " +
                    updateTones[update.tone],
            )
            .children(update === null ? processor : update.label),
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
    hubVersion,
    compact,
    live,
    columns,
    costs,
  }: {
    readonly hubVersion: string;
    readonly compact: boolean;
    readonly live: boolean;
    readonly columns: ReadonlyArray<MachineColumn>;
    readonly costs: RecentCosts | null;
  },
) {
  const { id } = machine.machine;

  const liveCell = (reading: "cpu" | "memory") =>
    LiveReadingCell(h, {
      key: `${reading}-${id}`,
      props: { machine: machine.machine, reading, compact, live },
    });

  const cells = {
    status: () => statusCell(h, machine, compact),
    cpu: () => liveCell("cpu"),
    memory: () => liveCell("memory"),
    disk: () =>
      ReadingCell(h, {
        machine: machine.machine,
        reading: "disk",
        share: machine.disk,
        compact,
        problem: isNearlyFull(machine.disk),
        named: machine.diskName !== null,
        warning: nearlyFullNote(machine),
      }),
    repositories: () => RepositoryTallies(h, machine.repositories, tallyCell(compact)),
    cost: () => CostCell(h, { costs, id, compact }),
  } satisfies Record<FleetColumn, () => View.Content<M, Hub>>;

  return OverviewRow(h, {
    id,
    href: AppRoute.Machine.href({ params: { machineId: id } }),
    label: machine.name,
    describedBy: "machine-note-" + id,
    compact,
    identity: identity(h, machine, { hubVersion, compact }),
    cells: columns.map((column) =>
      hasColumn(machine.machine, column)
        ? cells[column.column]()
        : emptyOverviewCell(h, column.column),
    ),
  });
}
