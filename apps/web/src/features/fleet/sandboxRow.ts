import { DateTime } from "effect";
import { TriangleAlert } from "lucide";

import { formatMinutes, wholeDays } from "#/ui/formatDuration.ts";
import { formatRelative } from "#/ui/formatRelativeTime.ts";
import { Icon } from "#/ui/Icon.ts";
import { integrationIcons } from "#/ui/integrationIcons.ts";
import { IconArt } from "#/ui/machineIcons/MachineIcon.ts";
import { plural } from "#/ui/plural.ts";
import { estimatedDollars, type RunningJob } from "@fleetfrog/protocol/domain/runnerPrices";
import {
  sandboxProviderNames,
  type AwakeSandbox,
  type EndedSandbox,
  type NotAwakeSandbox,
  type SandboxLifetime,
} from "@fleetfrog/protocol/domain/sandbox";

import {
  detailNote,
  emptyOverviewCell,
  overviewCell,
  OverviewPlainRow,
} from "../overview/OverviewTable.ts";
import { money } from "../usage/usageLabels.ts";
import { ReadingCell } from "./ReadingCell.ts";
import { readingLabels } from "./readingLabels.ts";
import { stateWords, type Listed } from "./sandboxGroup.ts";
import { cornerDot, statusDot } from "./statusDot.ts";
import { statusLabel } from "./statusLabel.ts";
import {
  describeDiskShare,
  describeMemoryShare,
  formatDiskSize,
  formatExactMemory,
  percent,
} from "./systemFormat.ts";
import { uptimeCell } from "./uptimeCell.ts";

import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";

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

const nearlyFullShare = 0.9;

const wideOnPhones =
  overviewCell +
  "col-span-6 @max-machines:flex @max-machines:flex-wrap @max-machines:items-baseline @max-machines:gap-x-3";

const hourlyPrice = new Intl.NumberFormat(undefined, {
  style: "currency",
  currency: "USD",
  currencyDisplay: "narrowSymbol",
  maximumFractionDigits: 3,
});

type AnySandbox = AwakeSandbox | NotAwakeSandbox | EndedSandbox;

const vCpus = ({ vcpus }: AnySandbox) => (vcpus === null ? null : plural(vcpus, "vCPU"));

const memory = ({ memoryBytes }: AnySandbox) =>
  memoryBytes === null ? null : formatExactMemory(memoryBytes);

const joined = (parts: ReadonlyArray<string | null>, separator: string) =>
  parts.filter((part) => part !== null).join(separator);

const describeSize = (sandbox: AnySandbox) => joined([vCpus(sandbox), memory(sandbox)], ", ");

function identityFrame<M>(h: Html.H<M>, compact: boolean) {
  return h.span.class(
    overviewCell +
      "col-span-6 flex items-center max-xs:flex-col max-xs:items-start max-xs:gap-1.5 " +
      (compact ? "gap-3" : "gap-3.5"),
  );
}

const iconSize = (compact: boolean) =>
  "drop-shadow-[0_2px_2px_rgb(0_0_0/0.16)] " + (compact ? "w-8 " : "w-11.25 ");

const nameStyle = (compact: boolean) =>
  "block leading-snug font-semibold wrap-anywhere max-xs:wrap-break-word " +
  (compact ? "text-[0.9375rem] " : "text-base ");

function identity<M>(
  h: Html.H<M>,
  { from: { provider }, sandbox }: Listed<AnySandbox>,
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
  const { id, name, createdBy, startedWith } = sandbox;
  const key = startedWith === null ? undefined : `Started with ${startedWith}`;

  return identityFrame(h, compact).children(
    h.span
      .attr("title", sandboxProviderNames[provider])
      .class("relative shrink-0")
      .children(
        IconArt(h, {
          key: id,
          icon: { _tag: "Integration", node: integrationIcons[provider] },
          className: iconSize(compact) + (awake ? "" : "opacity-60 grayscale"),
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
          .class(nameStyle(compact) + (awake ? "text-ink" : "text-ink-muted"))
          .children(
            name,
            h.span.class("sr-only").children(` on ${sandboxProviderNames[provider]}`),
            sandbox.ciRunner &&
              h.span.class("text-[0.8125rem] font-normal text-ink-muted").children(" · CI runner"),
          ),
        createdBy &&
          h.span
            .attr("title", key)
            .class("block text-[0.8125rem] leading-snug wrap-anywhere text-ink-muted")
            .children("Created by ", h.span.attr("data-personal", "").children(createdBy)),
        provider !== "fly" &&
          !(createdBy && key) &&
          h.span
            .class(detailNote(compact) + (!key && state !== null ? "@machines:hidden" : ""))
            .children(key ?? describeSize(sandbox)),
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
  { sandbox: { dollarsThisMonth }, from }: Listed<AnySandbox>,
  {
    compact,
    dollarsPerHour,
  }: { readonly compact: boolean; readonly dollarsPerHour: number | null },
) {
  if (dollarsThisMonth === null) {
    return emptyOverviewCell(h, "cost");
  }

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
      from.provider === "fly" &&
        h.span.class("block text-[0.8125rem] text-ink-muted").children("Estimated"),
      dollarsPerHour !== null &&
        h.span.class(detailNote(compact)).children(`${hourlyPrice.format(dollarsPerHour)} an hour`),
    );
}

const minute = 60_000;

function describeStop(stopsAt: DateTime.Utc, now: number) {
  const remaining = DateTime.toEpochMillis(stopsAt) - now;

  return remaining < minute ? "Stops within a minute" : `Stops in ${formatMinutes(remaining)}`;
}

const elapsed = (start: DateTime.Utc, now: number) =>
  Math.max(0, now - DateTime.toEpochMillis(start));

const timeSince = (start: DateTime.Utc, now: number) => formatMinutes(elapsed(start, now));

function sandboxUptimeCell<M>(h: Html.H<M>, start: DateTime.Utc, now: number) {
  return uptimeCell(
    h,
    h.span
      .attr("title", timeSince(start, now))
      .children(formatMinutes(wholeDays(elapsed(start, now)))),
  );
}

const showsUptime = (columns: ReadonlyArray<FleetColumn>) => columns.includes("uptime");

const awakeState = ({ awakeSince }: AwakeSandbox, { columns, now }: RowOptions) =>
  awakeSince === null || showsUptime(columns) ? "Running" : `Up ${timeSince(awakeSince, now)}`;

const stateLabel = ({ state }: NotAwakeSandbox) => {
  const words = stateWords(state);

  return words.charAt(0).toUpperCase() + words.slice(1);
};

const endedAgo = ({ endedAt, estimatedEnd }: EndedSandbox, now: number) =>
  `${estimatedEnd ? "Last seen" : "Ended"} ${formatRelative(endedAt, now)}`;

const ranFor = ({ ranSeconds }: SandboxLifetime) => `Ran ${formatMinutes(ranSeconds * 1000)}`;

const showsStatus = (columns: ReadonlyArray<FleetColumn>) => columns.includes("status");

function noAutoStop<M>(h: Html.H<M>) {
  return [Icon(h, TriangleAlert, "me-1 inline size-3.5 align-[-0.125em]"), "No auto-stop"];
}

const wrapsInTable = "@machines:text-balance @machines:whitespace-normal";

function awakeStatus<M>(h: Html.H<M>, sandbox: AwakeSandbox, options: RowOptions) {
  const { compact, now } = options;
  const { stops } = sandbox;

  return h.span
    .key("status")
    .class(wideOnPhones)
    .children(
      statusLabel(h, {
        running: true,
        className: wrapsInTable,
        children: awakeState(sandbox, options),
      }),
      stops?._tag === "OnlyWhenAsked" &&
        h.span
          .class(
            "block text-[0.8125rem] leading-snug font-medium whitespace-nowrap text-changes " +
              wrapsInTable,
          )
          .children(noAutoStop(h)),
      stops?._tag === "At" &&
        h.span
          .class(detailNote(compact) + "@machines:ps-4 " + wrapsInTable)
          .children(describeStop(stops.time, now)),
    );
}

function capacityCell<M>(h: Html.H<M>, reading: ReadingMetric, amount: string) {
  return h.span
    .key(reading)
    .class(overviewCell + "col-span-2 text-[0.8125rem] text-ink-muted @max-machines:self-start")
    .children(
      h.span.class("block @machines:sr-only").children(readingLabels[reading] + " "),
      amount,
    );
}

function sandboxReading<M>(
  h: Html.H<M>,
  { sandbox, from }: Listed<AwakeSandbox | NotAwakeSandbox>,
  { reading, compact }: { readonly reading: ReadingMetric; readonly compact: boolean },
) {
  const { memoryBytes } = sandbox;
  const awake = "usage" in sandbox;
  const { usage, disk } = awake ? sandbox : { usage: null, disk: null };

  const diskLimit =
    sandbox.diskLimitBytes === undefined ? null : formatDiskSize(sandbox.diskLimitBytes);

  const shown = {
    cpu: { share: usage?.cpuShare ?? null, amount: vCpus(sandbox) },
    memory: {
      share: usage?.memoryShare ?? null,
      amount:
        usage === null || memoryBytes === null
          ? memory(sandbox)
          : describeMemoryShare(usage.memoryShare, memoryBytes),
    },
    disk: {
      share: disk?.share ?? null,
      amount: disk === null ? diskLimit : describeDiskShare(disk.share, disk.totalBytes),
    },
  }[reading];

  if ((compact || from.provider === "fly") && shown.share === null && shown.amount !== null) {
    return capacityCell(h, reading, from.provider === "fly" ? `${shown.amount} max` : shown.amount);
  }

  return ReadingCell(h, {
    reading,
    compact,
    ...shown,
    unread: awake ? "not reported" : "not running",
    problem: reading === "disk" && (shown.share ?? 0) >= nearlyFullShare,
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
      amount: joined(["Peak", vCpus(sandbox)], ", "),
      title: "Highest while it ran",
    },
    memory: {
      share: lifetime?.peakMemoryShare ?? null,
      amount:
        lifetime !== null && lifetime.peakMemoryShare !== null && memoryBytes !== null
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

  if (compact && share === null) {
    const capacity = { cpu: vCpus(sandbox), memory: memory(sandbox), disk: null }[reading];

    if (capacity !== null) {
      return capacityCell(h, reading, capacity);
    }
  }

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

const rowId = ({ from: { provider }, sandbox: { id } }: Listed<AnySandbox>) => `${provider}:${id}`;

export function awakeRow<M>(h: Html.H<M>, listed: Listed<AwakeSandbox>, options: RowOptions) {
  const { columns, compact, now } = options;
  const { sandbox } = listed;
  const { awakeSince, dollarsPerHour, stops } = sandbox;

  const cells = {
    status: () => awakeStatus(h, sandbox, options),
    cpu: () => sandboxReading(h, listed, { reading: "cpu", compact }),
    memory: () => sandboxReading(h, listed, { reading: "memory", compact }),
    disk: () => sandboxReading(h, listed, { reading: "disk", compact }),
    uptime: () =>
      awakeSince === null ? emptyOverviewCell(h, "uptime") : sandboxUptimeCell(h, awakeSince, now),
    cost: () => costCell(h, listed, { compact, dollarsPerHour }),
  } satisfies Record<SandboxColumn, () => View.Content<M>>;

  return OverviewPlainRow(h, {
    id: rowId(listed),
    compact,
    identity: identity(h, listed, {
      awake: true,
      compact,
      state: showsStatus(columns)
        ? null
        : [
            awakeState(sandbox, options),
            ...(stops?._tag === "OnlyWhenAsked"
              ? [h.span.class("font-medium text-changes").children(noAutoStop(h))]
              : []),
            ...(stops?._tag === "At" ? [describeStop(stops.time, now)] : []),
          ],
    }),
    cells: columns.map((column) =>
      isSandboxColumn(column) ? cells[column]() : emptyOverviewCell(h, column),
    ),
  });
}

export function notAwakeRow<M>(
  h: Html.H<M>,
  listed: Listed<NotAwakeSandbox>,
  { columns, compact }: Omit<RowOptions, "now">,
) {
  const { sandbox } = listed;
  const state = stateLabel(sandbox);

  const cells = {
    status: () =>
      h.span
        .key("status")
        .class(wideOnPhones)
        .children(statusLabel(h, { running: false, className: wrapsInTable, children: state })),
    cpu: () => sandboxReading(h, listed, { reading: "cpu", compact }),
    memory: () => sandboxReading(h, listed, { reading: "memory", compact }),
    disk: () => sandboxReading(h, listed, { reading: "disk", compact }),
    uptime: () => emptyOverviewCell(h, "uptime"),
    cost: () => costCell(h, listed, { compact, dollarsPerHour: null }),
  } satisfies Record<SandboxColumn, () => View.Content<M>>;

  return OverviewPlainRow(h, {
    id: rowId(listed),
    compact,
    identity: identity(h, listed, {
      awake: false,
      compact,
      state: showsStatus(columns) ? null : [state],
    }),
    cells: columns.map((column) =>
      isSandboxColumn(column) ? cells[column]() : emptyOverviewCell(h, column),
    ),
  });
}

export function endedRow<M>(
  h: Html.H<M>,
  listed: Listed<EndedSandbox>,
  { columns, compact, now, endedThisMonth }: RowOptions & { readonly endedThisMonth: boolean },
) {
  const { sandbox } = listed;
  const { lifetime } = sandbox;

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
    uptime: () => emptyOverviewCell(h, "uptime"),
    cost: () =>
      endedThisMonth
        ? costCell(h, listed, { compact, dollarsPerHour: null })
        : emptyOverviewCell(h, "cost"),
  } satisfies Record<SandboxColumn, () => View.Content<M>>;

  return OverviewPlainRow(h, {
    id: rowId(listed),
    compact,
    identity: identity(h, listed, {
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

function jobCost(dollars: number) {
  if (dollars === 0) {
    return "Free";
  }

  return dollars < 0.001 ? `<${hourlyPrice.format(0.001)}` : hourlyPrice.format(dollars);
}

export function jobRow<M>(h: Html.H<M>, job: RunningJob, { columns, compact, now }: RowOptions) {
  const dollars = estimatedDollars(job, now);
  const repository = joined([job.repository, job.branch], " · ");
  const showRepository = showsStatus(columns);

  const info = showsUptime(columns)
    ? job.label
    : `${job.label} · Up ${timeSince(job.startedAt, now)}`;

  const cells = {
    status: () =>
      h.span
        .key("status")
        .attr("data-personal", "")
        .class(wideOnPhones + " text-[0.8125rem] wrap-anywhere")
        .children(
          h.span.class("block").children(job.repository),
          job.branch && h.span.class("block text-ink-muted").children(job.branch),
        ),
    cpu: () =>
      job.cores === null
        ? emptyOverviewCell(h, "cpu")
        : capacityCell(h, "cpu", plural(job.cores, "vCPU")),
    memory: () =>
      job.memory === null
        ? emptyOverviewCell(h, "memory")
        : capacityCell(h, "memory", `${job.memory} GB`),
    disk: () => emptyOverviewCell(h, "disk"),
    uptime: () => sandboxUptimeCell(h, job.startedAt, now),
    cost: () =>
      dollars === null
        ? emptyOverviewCell(h, "cost")
        : h.span
            .key("cost")
            .attr("data-personal", "")
            .class(wideOnPhones)
            .children(
              h.span.class("font-semibold tabular-nums").children(jobCost(dollars)),
              dollars !== 0 &&
                h.span.class("block text-[0.8125rem] text-ink-muted").children("Estimated"),
            ),
  } satisfies Record<SandboxColumn, () => View.Content<M>>;

  return OverviewPlainRow(h, {
    id: `github:${job.id}`,
    compact,
    identity: identityFrame(h, compact)
      .attr("data-personal", "")
      .children(
        h.span
          .attr("title", "GitHub")
          .class("relative shrink-0")
          .children(
            IconArt(h, {
              key: `github:${job.id}`,
              icon: { _tag: "Host", host: { name: "GitHub", logo: "github", colour: "black" } },
              className: iconSize(compact),
            }),
            statusDot(h, { running: true, className: cornerDot }),
          ),
        h.span
          .class("min-w-0 max-w-full wrap-anywhere")
          .children(
            h.span
              .class(nameStyle(compact) + "text-ink")
              .children(
                job.job,
                h.span
                  .class("font-normal text-ink-muted text-[0.8125rem]")
                  .children(` · ${job.workflow}`),
              ),
            h.span.class("block text-[0.8125rem] leading-snug text-ink-muted").children(info),
            !showRepository &&
              h.span.class("block text-[0.8125rem] text-ink-muted").children(repository),
          ),
      ),
    cells: columns.map((column) =>
      isSandboxColumn(column) ? cells[column]() : emptyOverviewCell(h, column),
    ),
  });
}
