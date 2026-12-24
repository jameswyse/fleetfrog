import { TriangleAlert } from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { Icon } from "#/ui/Icon.ts";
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
import { Gauge } from "./Gauge.ts";
import { OnlineUptime } from "./OnlineUptime.ts";
import { readingIcons, readingLabels } from "./readingLabels.ts";
import { describeReadingAmount, percent } from "./systemFormat.ts";

import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";

import type { Machine } from "@fleetfrog/protocol/domain/fleet";
import type { MachineFeature } from "@fleetfrog/protocol/domain/machineFeature";
import type { FleetColumn } from "@fleetfrog/protocol/domain/preferences";

import type { RecentCosts } from "../usage/recentCosts.ts";
import type { FleetMachine } from "./fleetView.ts";
import type { ReadingMetric } from "./readingSeries.ts";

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

function readingCell<M>(
  h: Html.H<M>,
  machine: FleetMachine,
  { reading, compact }: { reading: ReadingMetric; compact: boolean },
) {
  const share = machine[reading];
  const problem = reading === "disk" && isNearlyFull(share);
  const namesDisk = reading === "disk" && machine.diskName !== null;
  const warning = reading === "disk" ? nearlyFullNote(machine) : null;

  return h.span
    .key(reading)
    .class(
      overviewCell +
        "col-span-2 @max-machines:self-start " +
        (compact
          ? "@machines:grid @machines:grid-cols-[3.75rem_minmax(0,1fr)] @machines:items-center @machines:gap-x-2"
          : "@min-[64rem]:grid @min-[64rem]:grid-cols-[3.75rem_minmax(0,1fr)] @min-[64rem]:items-center @min-[64rem]:gap-x-2"),
    )
    .children(
      h.span
        .class(
          "flex items-baseline justify-between gap-2 " +
            (compact ? "@max-machines:mb-1" : "@max-[64rem]:mb-1.5"),
        )
        .children(
          h.span
            .class("self-center text-ink-muted @md:hidden")
            .children(Icon(h, readingIcons[reading], "size-3.75")),
          h.span
            .class("text-ink-muted @max-md:sr-only @machines:sr-only")
            .children(readingLabels[reading] + " "),
          share === null
            ? h.span
                .class("text-ink-muted")
                .children(
                  h.span.attr("aria-hidden", "true").children("–"),
                  h.span
                    .class("sr-only")
                    .children(machine.online ? "not reported yet" : "unknown while offline"),
                )
            : h.span
                .class(
                  "flex items-center gap-1 font-semibold tabular-nums @machines:text-[0.9375rem] " +
                    (problem ? "text-danger" : ""),
                )
                .children(
                  problem && Icon(h, TriangleAlert, "size-3.5"),
                  percent.format(share),
                  problem && h.span.class("sr-only").children("nearly full"),
                ),
        ),
      share !== null && Gauge(h, { share, problem }),
      share !== null &&
        (namesDisk || !compact) &&
        h.span
          .class(
            "col-span-2 truncate text-[0.8125rem] leading-snug text-ink-muted @max-machines:mt-1 " +
              (namesDisk ? "block" : "hidden @min-[64rem]:block"),
          )
          .children(describeReadingAmount(machine.machine, reading)),
      warning !== null &&
        h.span
          .class(
            "col-span-2 flex items-start gap-1 text-[0.8125rem] leading-snug font-medium text-danger",
          )
          .children(
            Icon(h, TriangleAlert, "mt-0.5 size-3.5 shrink-0"),
            h.span.class("min-w-0 wrap-anywhere").children(warning),
          ),
    );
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
    columns,
    costs,
  }: {
    readonly hubVersion: string;
    readonly compact: boolean;
    readonly columns: ReadonlyArray<MachineColumn>;
    readonly costs: RecentCosts | null;
  },
) {
  const { id } = machine.machine;

  const cells = {
    status: () => statusCell(h, machine, compact),
    cpu: () => readingCell(h, machine, { reading: "cpu", compact }),
    memory: () => readingCell(h, machine, { reading: "memory", compact }),
    disk: () => readingCell(h, machine, { reading: "disk", compact }),
    repositories: () => RepositoryTallies(h, machine.repositories, tallyCell(compact)),
    cost: () => CostCell(h, { costs, id, compact }),
  } satisfies Record<FleetColumn, () => View.Content<M>>;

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
