import { TriangleAlert } from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { Icon } from "#/ui/Icon.ts";
import { RelativeTime } from "#/ui/RelativeTime.ts";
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
import { isNearlyFull } from "./fleetView.ts";
import { Gauge } from "./Gauge.ts";
import { machineIdentity } from "./machineIdentity.ts";
import { OnlineUptime } from "./OnlineUptime.ts";
import { networkDirections, readingIcons, readingLabels } from "./readingLabels.ts";
import { describeReadingAmount, formatCelsius, formatSpeed, percent } from "./systemFormat.ts";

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
    ? `${disk.name} is ${percent.format(diskShare(disk) ?? 0)} full`
    : `${listed.format(unnamed.map(({ name }) => name))} are nearly full`;
}

function noReading<M>(h: Html.H<M>, { online }: FleetMachine) {
  return h.span
    .class("text-ink-muted")
    .children(
      h.span.attr("aria-hidden", "true").children("–"),
      h.span.class("sr-only").children(online ? "not reported" : "unknown while offline"),
    );
}

function figureCell<M>(
  h: Html.H<M>,
  options: {
    readonly metric: "network" | "temperature";
    readonly className: string;
    readonly figure: View.Content<M>;
  },
) {
  const { metric, className, figure } = options;

  return h.span
    .key(metric)
    .class(
      overviewCell +
        "flex items-baseline justify-between gap-x-2 tabular-nums @machines:block " +
        className,
    )
    .children(
      h.span
        .class("self-center text-ink-muted @md:hidden")
        .children(Icon(h, readingIcons[metric], "size-3.75")),
      h.span
        .class("text-ink-muted @max-md:sr-only @machines:sr-only")
        .children(readingLabels[metric] + " "),
      figure,
    );
}

function networkCell<M>(h: Html.H<M>, machine: FleetMachine, compact: boolean) {
  const { network } = machine;

  const speeds = network && {
    received: network.receivedBytesPerSecond,
    sent: network.sentBytesPerSecond,
  };

  return figureCell(h, {
    metric: "network",
    className: "col-span-4",
    figure:
      speeds === null
        ? noReading(h, machine)
        : h.span
            .class(
              "flex min-w-0 flex-wrap gap-x-3 leading-snug @max-machines:justify-end " +
                (compact ? "" : "@machines:flex-col"),
            )
            .children(
              networkDirections.map(({ name, label, arrow }) =>
                h.span
                  .key(name)
                  .class("flex items-center gap-1 font-medium")
                  .children(
                    Icon(h, arrow, "size-3.25 shrink-0 text-ink-muted"),
                    h.span.class("sr-only").children(label + " "),
                    formatSpeed(speeds[name]) + " ",
                  ),
              ),
            ),
  });
}

function temperatureCell<M>(h: Html.H<M>, machine: FleetMachine) {
  const { temperature } = machine;

  return figureCell(h, {
    metric: "temperature",
    className: "col-span-2 flex-wrap",
    figure:
      temperature === null
        ? noReading(h, machine)
        : h.span
            .class("font-semibold @machines:text-[0.9375rem]")
            .children(formatCelsius(temperature)),
  });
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
            ? noReading(h, machine)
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
    network: () => networkCell(h, machine, compact),
    temperature: () => temperatureCell(h, machine),
    repositories: () => RepositoryTallies(h, machine.repositories, tallyCell(compact)),
    cost: () => CostCell(h, { costs, id, compact }),
  } satisfies Record<FleetColumn, () => View.Content<M>>;

  return OverviewRow(h, {
    id,
    href: AppRoute.Machine.href({ params: { machineId: id } }),
    label: machine.name,
    describedBy: "machine-note-" + id,
    compact,
    identity: h.span
      .class(overviewCell + "col-span-4")
      .children(machineIdentity(h, machine, { hubVersion, compact })),
    cells: columns.map((column) =>
      hasColumn(machine.machine, column)
        ? cells[column.column]()
        : emptyOverviewCell(h, column.column),
    ),
  });
}
