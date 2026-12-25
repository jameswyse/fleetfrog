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
import { cornerDot, statusDot } from "./statusDot.ts";
import { statusLabel } from "./statusLabel.ts";
import { describeDiskShare, describeMemoryShare, formatMemory, percent } from "./systemFormat.ts";

import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";

import type { AwakeSandbox, EndedSandbox, SandboxLifetime } from "@fleetfrog/protocol/domain/boat";
import type { FleetColumn } from "@fleetfrog/protocol/domain/preferences";

import type { ReadingMetric } from "./readingSeries.ts";

interface RowOptions {
  readonly columns: ReadonlyArray<FleetColumn>;
  readonly compact: boolean;
  readonly now: number;
}

type SandboxColumn = Exclude<FleetColumn, "network" | "temperature" | "repositories">;

export const isSandboxColumn = (column: FleetColumn): column is SandboxColumn =>
  column !== "network" && column !== "temperature" && column !== "repositories";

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

const describeSize = (sandbox: AwakeSandbox | EndedSandbox) =>
  `${vCpus(sandbox)}, ${formatMemory(sandbox.memoryBytes)}`;

function identity<M>(
  h: Html.H<M>,
  sandbox: AwakeSandbox | EndedSandbox,
  {
    awake,
    compact,
    state,
  }: {
    readonly awake: boolean;
    readonly compact: boolean;
    readonly state: ReadonlyArray<string | View.Content<M>> | null;
  },
) {
  const { id, name, startedWith } = sandbox;

  return h.span
    .class(
      overviewCell +
        "col-span-6 flex items-center max-xs:flex-col max-xs:items-start max-xs:gap-1.5 " +
        (compact ? "gap-3" : "gap-3.5"),
    )
    .children(
      h.span
        .attr("title", "Boat")
        .class("relative shrink-0")
        .children(
          IconArt(h, {
            key: id,
            icon: { _tag: "Logo", name: "boat" },
            className:
              "drop-shadow-[0_2px_2px_rgb(0_0_0/0.16)] " +
              (compact ? "w-8 " : "w-11.25 ") +
              (awake ? "" : "opacity-60 grayscale"),
          }),
          state !== null && statusDot(h, { running: awake, className: cornerDot }),
        ),
      h.span
        .class(
          "min-w-0 max-w-full " +
            (compact
              ? "@machines:flex @machines:flex-wrap @machines:items-baseline @machines:gap-x-3"
              : ""),
        )
        .children(
          h.span
            .class(
              "block leading-snug font-semibold wrap-anywhere max-xs:wrap-break-word " +
                (compact ? "text-[0.9375rem] " : "text-base ") +
                (awake ? "text-ink" : "text-ink-muted"),
            )
            .children(name),
          h.span
            .class(
              detailNote(compact) +
                (startedWith === null && state !== null ? "@machines:hidden" : ""),
            )
            .children(startedWith === null ? describeSize(sandbox) : `Started with ${startedWith}`),
          state !== null &&
            h.span
              .class("block text-[0.8125rem] leading-snug text-ink-muted")
              .children(
                state.flatMap((part, index) => [
                  index > 0 && " · ",
                  h.span.class("whitespace-nowrap").children(part),
                ]),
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

const awakeFor = ({ awakeSince }: AwakeSandbox, now: number) =>
  `Up ${formatMinutes(now - DateTime.toEpochMillis(awakeSince))}`;

const endedAgo = ({ endedAt }: EndedSandbox, now: number) =>
  `Ended ${formatRelative(endedAt, now)}`;

const ranFor = ({ ranSeconds }: SandboxLifetime) => `Ran ${formatMinutes(ranSeconds * 1000)}`;

const showsStatus = (columns: ReadonlyArray<FleetColumn>) => columns.includes("status");

function noAutoStop<M>(h: Html.H<M>) {
  return [Icon(h, TriangleAlert, "me-1 inline size-3.5 align-[-0.125em]"), "No auto-stop"];
}

const wrapsInTable = "@machines:text-balance @machines:whitespace-normal";

function awakeStatus<M>(h: Html.H<M>, sandbox: AwakeSandbox, { compact, now }: RowOptions) {
  const { stopsAt } = sandbox;

  return h.span
    .key("status")
    .class(wideOnPhones)
    .children(
      statusLabel(h, {
        running: true,
        className: wrapsInTable,
        children: awakeFor(sandbox, now),
      }),
      stopsAt === null
        ? h.span
            .class(
              "block text-[0.8125rem] leading-snug font-medium whitespace-nowrap text-changes " +
                wrapsInTable,
            )
            .children(noAutoStop(h))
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
  const { usage, disk, memoryBytes } = sandbox;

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

function pastReading<M>(
  h: Html.H<M>,
  sandbox: EndedSandbox,
  { reading, compact }: { readonly reading: ReadingMetric; readonly compact: boolean },
) {
  const { lifetime, disk, memoryBytes } = sandbox;

  const { share, amount, title } = {
    cpu: {
      share: lifetime?.peakCpuShare ?? null,
      amount: `Peak, ${vCpus(sandbox)}`,
      title: "Highest while it ran",
    },
    memory: {
      share: lifetime?.peakMemoryShare ?? null,
      amount:
        lifetime !== null && lifetime.peakMemoryShare !== null
          ? `Peak, ${describeMemoryShare(lifetime.peakMemoryShare, memoryBytes)}`
          : null,
      title: "Highest while it ran",
    },
    disk: {
      share: disk?.share ?? null,
      amount: disk && describeDiskShare(disk.share, disk.totalBytes),
      title: "Full when it ended",
    },
  }[reading];

  return ReadingCell(h, {
    reading,
    compact,
    share,
    unread: "not reported",
    amount: share === null ? null : amount,
    past: true,
    ...(share !== null && {
      title,
      spoken: `${percent.format(share)}, ${title.toLowerCase()}`,
    }),
  });
}

export function awakeRow<M>(h: Html.H<M>, sandbox: AwakeSandbox, options: RowOptions) {
  const { columns, compact, now } = options;
  const { id, dollarsPerHour, stopsAt } = sandbox;

  const cells = {
    status: () => awakeStatus(h, sandbox, options),
    cpu: () => sandboxReading(h, sandbox, { reading: "cpu", compact }),
    memory: () => sandboxReading(h, sandbox, { reading: "memory", compact }),
    disk: () => sandboxReading(h, sandbox, { reading: "disk", compact }),
    cost: () => costCell(h, sandbox, { compact, dollarsPerHour }),
  } satisfies Record<SandboxColumn, () => View.Content<M>>;

  return OverviewPlainRow(h, {
    id,
    compact,
    identity: identity(h, sandbox, {
      awake: true,
      compact,
      state: showsStatus(columns)
        ? null
        : [
            awakeFor(sandbox, now),
            stopsAt === null
              ? h.span.class("font-medium text-changes").children(noAutoStop(h))
              : describeStop(stopsAt, now),
          ],
    }),
    cells: columns.map((column) =>
      isSandboxColumn(column) ? cells[column]() : emptyOverviewCell(h, column),
    ),
  });
}

export function endedRow<M>(
  h: Html.H<M>,
  sandbox: EndedSandbox,
  { columns, compact, now, endedThisMonth }: RowOptions & { readonly endedThisMonth: boolean },
) {
  const { id, lifetime } = sandbox;

  const status = () =>
    h.span
      .key("status")
      .class(wideOnPhones)
      .children(
        statusLabel(h, {
          running: false,
          className: wrapsInTable,
          children: endedAgo(sandbox, now),
        }),
        lifetime !== null &&
          h.span
            .class(
              "block text-[0.8125rem] leading-snug text-ink-muted @machines:ps-4 " + wrapsInTable,
            )
            .children(ranFor(lifetime)),
      );

  const cells = {
    status,
    cpu: () => pastReading(h, sandbox, { reading: "cpu", compact }),
    memory: () => pastReading(h, sandbox, { reading: "memory", compact }),
    disk: () => pastReading(h, sandbox, { reading: "disk", compact }),
    cost: () =>
      endedThisMonth
        ? costCell(h, sandbox, { compact, dollarsPerHour: null })
        : emptyOverviewCell(h, "cost"),
  } satisfies Record<SandboxColumn, () => View.Content<M>>;

  return OverviewPlainRow(h, {
    id,
    compact,
    identity: identity(h, sandbox, {
      awake: false,
      compact,
      state: showsStatus(columns)
        ? null
        : [endedAgo(sandbox, now), ...(lifetime === null ? [] : [ranFor(lifetime)])],
    }),
    cells: columns.map((column) =>
      isSandboxColumn(column) ? cells[column]() : emptyOverviewCell(h, column),
    ),
  });
}
