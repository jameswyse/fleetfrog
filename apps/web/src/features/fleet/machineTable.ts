import {
  ArrowDown,
  ArrowDownUp,
  ArrowUp,
  ChevronRight,
  Folder,
  Pencil,
  TriangleAlert,
} from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { Icon } from "#/ui/Icon.ts";
import { LucideSymbol, MachineArt } from "#/ui/machineIcons/MachineIcon.ts";
import { plural } from "#/ui/plural.ts";
import { RelativeTime } from "#/ui/RelativeTime.ts";
import { sharedElement } from "#/ui/sharedElement.ts";
import { fleetColumns } from "@fleetfrog/protocol/domain/preferences";
import { diskUsedBytes } from "@fleetfrog/protocol/domain/usageShares";

import { describeAgentUpdate } from "./AgentUpdate.ts";
import { Gauge } from "./Gauge.ts";
import { OnlineUptime } from "./OnlineUptime.ts";
import { readingIcons, readingLabels } from "./readingLabels.ts";
import {
  formatDiskSize,
  describeProcessorCount,
  formatMemoryInUse,
  percent,
} from "./systemFormat.ts";

import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";

import type { MachineGroup } from "@fleetfrog/protocol/domain/machineGroup";
import type { FleetColumn, FleetSort, FleetView } from "@fleetfrog/protocol/domain/preferences";

import type { FleetMachine, FleetSection } from "./fleetView.ts";
import type { ReadingMetric } from "./readingSeries.ts";

export const columnLabels = {
  status: "Status",
  ...readingLabels,
  repositories: "Repos",
} satisfies Record<FleetColumn, string>;

const columns =
  "grid grid-cols-6 gap-x-3 ps-4 pe-8 @md:gap-x-4 @md:pe-10 @machines:grid-flow-col @machines:auto-cols-[minmax(0,1fr)] @machines:grid-cols-[minmax(12rem,1.7fr)] @min-[68rem]:gap-x-8 @min-[68rem]:ps-6 @min-[68rem]:pe-12";

const cell = "min-w-0 @machines:col-span-1 ";
const note = "text-[0.8125rem] leading-snug text-ink-muted ";

function detailNote(compact: boolean) {
  return note + (compact ? "hidden " : "block truncate ");
}

function readingNote({ machine: { usage, info } }: FleetMachine, reading: ReadingMetric) {
  const { system } = info;

  if (usage === null || system === null) {
    return null;
  }

  const { memoryUsedBytes, disk } = usage;

  return {
    cpu: describeProcessorCount(system),
    memory: memoryUsedBytes === null ? null : `${formatMemoryInUse(memoryUsedBytes)} used`,
    disk: disk && `${formatDiskSize(disk.totalBytes - diskUsedBytes(disk))} free`,
  }[reading];
}

function readingCell<M>(
  h: Html.H<M>,
  machine: FleetMachine,
  { reading, compact }: { reading: ReadingMetric; compact: boolean },
) {
  const share = machine[reading];
  const problem = reading === "disk" && machine.diskNearlyFull;

  return h.span
    .key(reading)
    .class(
      cell +
        "col-span-2 " +
        (compact
          ? "@machines:grid @machines:grid-cols-[3.75rem_minmax(0,1fr)] @machines:items-center @machines:gap-2"
          : ""),
    )
    .children(
      h.span
        .class(
          "flex items-baseline justify-between gap-2 " +
            (compact ? "@max-machines:mb-1" : "mb-1.5"),
        )
        .children(
          h.span
            .class("self-center text-ink-muted @md:hidden")
            .children(Icon(h, readingIcons[reading], "size-3.75")),
          h.span
            .class("text-ink-muted @max-md:sr-only @machines:sr-only")
            .children(columnLabels[reading] + " "),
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
          share !== null &&
            h.span
              .class(
                note +
                  "hidden truncate font-normal whitespace-nowrap " +
                  (compact ? "" : "@min-[68rem]:block"),
              )
              .children(readingNote(machine, reading)),
        ),
      share !== null && Gauge(h, { share, problem }),
    );
}

function statusCell<M>(h: Html.H<M>, { machine, online }: FleetMachine, compact: boolean) {
  const { connection } = machine;
  const { system } = machine.info;

  return h.span
    .key("status")
    .class(cell + "col-span-2 @max-machines:text-end")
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
                OnlineUptime(h, { key: "uptime", props: { bootedAt: system.bootedAt } }),
              ]
            : connection.lastSeenAt === null
              ? "Never connected"
              : RelativeTime(h, { key: "seen", props: { at: connection.lastSeenAt } }),
        ),
    );
}

function tally<M>(
  h: Html.H<M>,
  { count, symbol, label, tone }: { count: number; symbol: string; label: string; tone: string },
) {
  return (
    count > 0 &&
    h.span
      .key(label)
      .attr("title", `${plural(count, "repository", "repositories")} ${label}`)
      .class("whitespace-nowrap " + tone)
      .children(
        h.span.attr("aria-hidden", "true").children(symbol),
        String(count),
        h.span.class("sr-only").children(` ${label} `),
      )
  );
}

function repositoriesCell<M>(
  h: Html.H<M>,
  { repositories: { total, problems, uncommitted, toPush, toPull } }: FleetMachine,
  compact: boolean,
) {
  const clean = problems + uncommitted + toPush + toPull === 0;

  return h.span
    .key("repositories")
    .class(
      cell +
        "col-span-6 @max-machines:flex @max-machines:flex-wrap @max-machines:gap-x-4 " +
        (compact
          ? "@machines:flex @machines:flex-wrap @machines:items-center @machines:gap-x-3"
          : ""),
    )
    .children(
      h.span.class("flex items-center gap-2.5 font-medium whitespace-nowrap").children(
        total === 0
          ? h.span.class("font-normal text-ink-muted").children("No repos")
          : plural(total, "repo"),
        problems > 0 &&
          h.span
            .attr("title", `${plural(problems, "repository", "repositories")} with problems`)
            .class("inline-flex items-center gap-1 text-danger")
            .children(
              Icon(h, TriangleAlert, "size-3.5"),
              String(problems),
              h.span.class("sr-only").children(" with problems "),
            ),
      ),
      total > 0 &&
        h.span
          .class("flex items-center gap-x-3 truncate text-[0.8125rem] leading-snug font-medium")
          .children(
            clean && h.span.class("text-clean").children("✓ Clean"),
            tally(h, {
              count: uncommitted,
              symbol: "● ",
              label: "with uncommitted changes",
              tone: "text-changes",
            }),
            tally(h, { count: toPush, symbol: "↑", label: "to push", tone: "text-sync" }),
            tally(h, { count: toPull, symbol: "↓", label: "to pull", tone: "text-sync" }),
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
    .class(cell + "col-span-4 flex items-center " + (compact ? "gap-3" : "gap-3.5"))
    .children(
      h.span
        .class("shared-element shrink-0")
        .onMount(sharedElement({ name: "machine-art-" + machine.id }))
        .children(
          MachineArt(h, {
            key: "art",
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

function machineRow<M>(
  h: Html.H<M>,
  machine: FleetMachine,
  { hubVersion, view }: { hubVersion: string; view: FleetView },
) {
  const { id } = machine.machine;
  const { compact, hiddenColumns } = view;

  const cells = {
    status: () => statusCell(h, machine, compact),
    cpu: () => readingCell(h, machine, { reading: "cpu", compact }),
    memory: () => readingCell(h, machine, { reading: "memory", compact }),
    disk: () => readingCell(h, machine, { reading: "disk", compact }),
    repositories: () => repositoriesCell(h, machine, compact),
  } satisfies Record<FleetColumn, () => View.Content<M>>;

  return h.li
    .key(id)
    .class("border-line not-first:border-t")
    .children(
      h.a
        .attrs({
          href: AppRoute.Machine.href({ params: { machineId: id } }),
          "aria-label": machine.name,
          "aria-describedby": `machine-note-${id} machine-${id}`,
        })
        .class(
          columns +
            " group relative items-center text-sm hover:bg-surface-raised focus-visible:-outline-offset-2 " +
            (compact
              ? "gap-y-1 py-1.5 @machines:min-h-11 @machines:py-1"
              : "gap-y-3 py-3 @machines:min-h-17 @machines:py-2"),
        )
        .children(
          identity(h, machine, { hubVersion, compact }),
          h.span
            .attr("id", "machine-" + id)
            .class("contents")
            .children(
              fleetColumns
                .filter((column) => !hiddenColumns.includes(column))
                .map((column) => cells[column]()),
            ),
          Icon(
            h,
            ChevronRight,
            "absolute end-2.5 top-1/2 @md:end-3.5 -translate-y-1/2 text-ink-muted group-hover:text-accent-text @min-[68rem]:end-5 rtl:-scale-x-100",
          ),
        ),
    );
}

function sortButton<M>(
  h: Html.H<M>,
  {
    column,
    sort,
    onSort,
  }: {
    column: FleetColumn;
    sort: FleetSort | null;
    onSort: (sort: FleetSort | null) => M;
  },
) {
  const label = columnLabels[column];
  const descending = sort?.by === column ? sort.descending : null;
  const icon = column === "status" || column === "repositories" ? null : readingIcons[column];

  const [direction, next, arrow] =
    descending === null
      ? (["", { by: column, descending: true }, ArrowDownUp] as const)
      : descending
        ? ([", currently descending", { by: column, descending: false }, ArrowDown] as const)
        : ([", currently ascending", null, ArrowUp] as const);

  return h.button
    .key(column)
    .attrs({ type: "button", "aria-label": `Sort by ${label}${direction}` })
    .on("click", onSort(next))
    .class(
      "group/sort hidden min-h-8 items-center gap-1.5 justify-self-start rounded text-[0.8125rem] font-medium whitespace-nowrap hover:text-accent-text @machines:flex " +
        (descending === null ? "text-ink-muted" : "text-ink"),
    )
    .children(
      icon !== null && Icon(h, icon, "size-3.75 opacity-70"),
      label,
      Icon(
        h,
        arrow,
        "size-3.25 " +
          (descending === null
            ? "opacity-0 group-hover/sort:opacity-70 group-focus-visible/sort:opacity-70"
            : ""),
      ),
    );
}

export function MachineSection<M>(
  h: Html.H<M>,
  {
    section: { group, machines },
    title,
    hubVersion,
    view,
    onSort,
    onEdit,
  }: {
    readonly section: FleetSection;
    readonly title: string;
    readonly hubVersion: string;
    readonly view: FleetView;
    readonly onSort: (sort: FleetSort | null) => M;
    readonly onEdit: (group: MachineGroup) => M;
  },
) {
  const headingId = "machines-" + (group?.id ?? "other");

  return h.section
    .key(headingId)
    .attrs({ "aria-labelledby": headingId, "data-color": group?.color ?? "none" })
    .class("space-y-1.5")
    .children(
      h.div.class(columns + " items-center border-x border-transparent").children(
        h.div.class(cell + "col-span-6 flex min-h-9 items-center gap-2.5").children(
          group !== null &&
            h.span
              .class("group-mark")
              .children(
                group.icon === null
                  ? Icon(h, Folder, "size-4.5")
                  : LucideSymbol(h, { key: "icon", name: group.icon, className: "size-4.5" }),
              ),
          h.h2
            .attr("id", headingId)
            .class("flex min-w-0 items-baseline gap-2 text-base font-semibold")
            .children(
              h.span
                .class("shared-element truncate")
                .onMount(sharedElement({ name: headingId }))
                .children(title),
              h.span
                .class("text-sm font-normal text-ink-muted tabular-nums")
                .children(String(machines.length)),
            ),
          group !== null &&
            h.button
              .attrs({
                type: "button",
                "aria-label": `Edit ${group.name}`,
                title: "Edit group",
              })
              .on("click", onEdit(group))
              .class(
                "grid size-7 shrink-0 place-items-center rounded-md text-ink-muted hover:bg-surface-raised hover:text-ink",
              )
              .children(Icon(h, Pencil, "size-3.5")),
        ),
        machines.length > 0 &&
          fleetColumns
            .filter((column) => !view.hiddenColumns.includes(column))
            .map((column) => sortButton(h, { column, sort: view.sort, onSort })),
      ),
      machines.length === 0 && group !== null
        ? h.div
            .class(
              "flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border border-dashed border-line px-4 py-4 text-sm text-ink-muted",
            )
            .children(
              "No machines in this group.",
              h.button
                .attr("type", "button")
                .on("click", onEdit(group))
                .class("font-medium text-accent-text hover:underline")
                .children("Choose machines"),
            )
        : h.ul
            .class("overflow-hidden rounded-xl border border-line bg-surface")
            .children(machines.map((machine) => machineRow(h, machine, { hubVersion, view }))),
    );
}
