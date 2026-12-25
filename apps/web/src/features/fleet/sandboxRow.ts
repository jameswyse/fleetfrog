import { DateTime } from "effect";
import { TriangleAlert } from "lucide";

import { formatMinutes } from "#/ui/formatDuration.ts";
import { formatRelative } from "#/ui/formatRelativeTime.ts";
import { Icon } from "#/ui/Icon.ts";
import { IconArt } from "#/ui/machineIcons/MachineIcon.ts";
import { plural } from "#/ui/plural.ts";

import {
  detailNote,
  emptyOverviewCell,
  overviewCell,
  OverviewPlainRow,
} from "../overview/OverviewTable.ts";
import { money } from "../usage/usageLabels.ts";
import { isNearlyFull } from "./fleetView.ts";
import { ReadingCell } from "./ReadingCell.ts";
import { statusLabel } from "./statusLabel.ts";
import { describeDiskShare, describeMemoryShare, formatMemory } from "./systemFormat.ts";

import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";

import type { AwakeSandbox, EndedSandbox } from "@fleetfrog/protocol/domain/boat";
import type { FleetColumn } from "@fleetfrog/protocol/domain/preferences";

import type { ReadingMetric } from "./readingSeries.ts";

interface RowOptions {
  readonly columns: ReadonlyArray<FleetColumn>;
  readonly compact: boolean;
  readonly now: number;
}

const wideOnPhones =
  overviewCell +
  "col-span-6 @max-machines:flex @max-machines:flex-wrap @max-machines:items-baseline @max-machines:gap-x-3";

const hourlyPrice = new Intl.NumberFormat(undefined, {
  style: "currency",
  currency: "USD",
  currencyDisplay: "narrowSymbol",
  maximumFractionDigits: 3,
});

const vCpus = ({ vcpus }: AwakeSandbox | EndedSandbox) => plural(vcpus, "vCPU");

function identity<M>(
  h: Html.H<M>,
  sandbox: AwakeSandbox | EndedSandbox,
  { awake, compact }: { readonly awake: boolean; readonly compact: boolean },
) {
  const { id, name, startedWith, memoryBytes } = sandbox;

  return h.span
    .class(overviewCell + "col-span-6 flex items-center " + (compact ? "gap-3" : "gap-3.5"))
    .children(
      IconArt(h, {
        key: id,
        icon: { _tag: "Device", name: "sandbox" },
        className:
          "drop-shadow-[0_2px_2px_rgb(0_0_0/0.16)] " +
          (compact ? "w-8 " : "w-11.25 ") +
          (awake ? "" : "opacity-60 grayscale"),
      }),
      h.span
        .class(
          "min-w-0 " + (compact ? "@machines:flex @machines:items-baseline @machines:gap-3" : ""),
        )
        .children(
          h.span
            .class(
              "block leading-snug font-semibold wrap-anywhere " +
                (compact ? "text-[0.9375rem] " : "text-base ") +
                (awake ? "text-ink" : "text-ink-muted"),
            )
            .children(name),
          h.span
            .class(detailNote(compact))
            .children(
              startedWith === null
                ? `${vCpus(sandbox)}, ${formatMemory(memoryBytes)}`
                : `Started with ${startedWith}`,
            ),
        ),
    );
}

function costCell<M>(
  h: Html.H<M>,
  { dollarsThisMonth }: AwakeSandbox | EndedSandbox,
  {
    compact,
    dollarsPerHour,
  }: { readonly compact: boolean; readonly dollarsPerHour: number | null },
) {
  return h.span
    .key("cost")
    .class(wideOnPhones)
    .children(
      h.span
        .class("block leading-snug whitespace-nowrap")
        .children(
          h.span
            .class("text-ink-muted @machines:sr-only")
            .children("Cost ", h.span.class("sr-only").children("this month ")),
          h.span
            .class(
              "font-semibold tabular-nums @machines:text-[0.9375rem] " +
                (dollarsPerHour === null ? "text-ink-muted" : ""),
            )
            .children(money(dollarsThisMonth)),
        ),
      dollarsPerHour !== null &&
        h.span.class(detailNote(compact)).children(`${hourlyPrice.format(dollarsPerHour)} an hour`),
    );
}

const minute = 60_000;

function describeStop(stopsAt: DateTime.Utc, now: number) {
  const remaining = DateTime.toEpochMillis(stopsAt) - now;

  return remaining < minute ? "Stops within a minute" : `Stops in ${formatMinutes(remaining)}`;
}

const wrapsInTable = "@machines:text-balance @machines:whitespace-normal";

function awakeStatus<M>(
  h: Html.H<M>,
  { awakeSince, stopsAt }: AwakeSandbox,
  { compact, now }: RowOptions,
) {
  return h.span
    .key("status")
    .class(wideOnPhones)
    .children(
      statusLabel(h, {
        running: true,
        className: wrapsInTable,
        children: `Up ${formatMinutes(now - DateTime.toEpochMillis(awakeSince))}`,
      }),
      stopsAt === null
        ? h.span
            .class(
              "block text-[0.8125rem] leading-snug font-medium whitespace-nowrap text-changes " +
                wrapsInTable,
            )
            .children(
              Icon(h, TriangleAlert, "me-1 inline size-3.5 align-[-0.125em]"),
              "No auto-stop",
            )
        : h.span
            .class(detailNote(compact) + "@machines:ps-4 " + wrapsInTable)
            .children(describeStop(stopsAt, now)),
    );
}

function sandboxReading<M>(
  h: Html.H<M>,
  sandbox: AwakeSandbox,
  { reading, compact }: { readonly reading: ReadingMetric; readonly compact: boolean },
) {
  const { usage, memoryBytes } = sandbox;
  const disk = usage?.disk ?? null;

  const shown = {
    cpu: { share: usage?.cpuShare ?? null, amount: vCpus(sandbox) },
    memory: {
      share: usage?.memoryShare ?? null,
      amount:
        usage === null
          ? formatMemory(memoryBytes)
          : describeMemoryShare(usage.memoryShare, memoryBytes),
    },
    disk: {
      share: disk?.share ?? null,
      amount: disk && describeDiskShare(disk.share, disk.totalBytes),
    },
  }[reading];

  return ReadingCell(h, {
    reading,
    compact,
    ...shown,
    unread: "not reported yet",
    problem: reading === "disk" && isNearlyFull(shown.share),
  });
}

export function awakeRow<M>(h: Html.H<M>, sandbox: AwakeSandbox, options: RowOptions) {
  const { columns, compact } = options;
  const { id, dollarsPerHour } = sandbox;

  const cells = {
    status: () => awakeStatus(h, sandbox, options),
    cpu: () => sandboxReading(h, sandbox, { reading: "cpu", compact }),
    memory: () => sandboxReading(h, sandbox, { reading: "memory", compact }),
    disk: () => sandboxReading(h, sandbox, { reading: "disk", compact }),
    network: () => emptyOverviewCell(h, "network"),
    temperature: () => emptyOverviewCell(h, "temperature"),
    repositories: () => emptyOverviewCell(h, "repositories"),
    cost: () => costCell(h, sandbox, { compact, dollarsPerHour }),
  } satisfies Record<FleetColumn, () => View.Content<M>>;

  return OverviewPlainRow(h, {
    id,
    compact,
    identity: identity(h, sandbox, { awake: true, compact }),
    cells: columns.map((column) => cells[column]()),
  });
}

export function endedRow<M>(
  h: Html.H<M>,
  sandbox: EndedSandbox,
  { columns, compact, now, endedThisMonth }: RowOptions & { readonly endedThisMonth: boolean },
) {
  const { id, endedAt, ranSecondsThisMonth } = sandbox;

  const status = () =>
    h.span
      .key("status")
      .class(wideOnPhones + " @machines:w-max")
      .children(
        statusLabel(h, { running: false, children: `Ended ${formatRelative(endedAt, now)}` }),
        endedThisMonth &&
          h.span
            .class(detailNote(compact) + "@machines:ps-4")
            .children(`Ran ${formatMinutes(ranSecondsThisMonth * 1000)} this month`),
      );

  return OverviewPlainRow(h, {
    id,
    compact,
    identity: identity(h, sandbox, { awake: false, compact }),
    cells: columns.map((column) => {
      switch (column) {
        case "status":
          return status();
        case "cost":
          return endedThisMonth
            ? costCell(h, sandbox, { compact, dollarsPerHour: null })
            : emptyOverviewCell(h, column);
        case "cpu":
        case "memory":
        case "disk":
        case "network":
        case "temperature":
        case "repositories":
          return emptyOverviewCell(h, column);

        default: {
          const _exhaustive: never = column;

          return _exhaustive;
        }
      }
    }),
  });
}
