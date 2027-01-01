import { Pause, TriangleAlert } from "lucide";

import { Gauge } from "#/ui/Gauge.ts";
import { Icon } from "#/ui/Icon.ts";
import { diskShare } from "@fleetfrog/protocol/domain/disk";

import { overviewCell } from "../overview/OverviewTable.ts";
import { readingIcons, readingLabels } from "./readingLabels.ts";
import { describeCapacity, describeReadingAmount, percent, shownDiskOf } from "./systemFormat.ts";

import type { Html } from "effect/ui/html";

import type { Machine } from "@fleetfrog/protocol/domain/fleet";

import type { ReadingMetric } from "./readingSeries.ts";

export const notUpdating = "Not updating";

export const unreadNote = ({ connection }: Machine) =>
  connection._tag === "Online" ? "not reported" : "unknown while offline";

export function missingReading<M>(h: Html.H<M>, unread: string) {
  return h.span
    .class("text-ink-muted")
    .children(
      h.span.attr("aria-hidden", "true").children("–"),
      h.span.class("sr-only").children(unread),
    );
}

const readingLabel = <M>(h: Html.H<M>, reading: ReadingMetric) =>
  reading === "memory"
    ? [
        h.span.class("md:hidden").children("RAM "),
        h.span.class("max-md:hidden").children("Memory "),
      ]
    : readingLabels[reading] + " ";

export function ReadingCell<M>(
  h: Html.H<M>,
  {
    reading,
    share,
    unread,
    amount,
    compact,
    problem = false,
    keepsAmount = false,
    stopped = false,
    past = false,
    title,
    spoken = null,
  }: {
    readonly reading: ReadingMetric;
    readonly share: number | null;
    readonly unread: string;
    readonly amount: string | null;
    readonly compact: boolean;
    readonly problem?: boolean;
    readonly keepsAmount?: boolean;
    readonly stopped?: boolean;
    readonly past?: boolean;
    readonly title?: string;
    readonly spoken?: string | null;
  },
) {
  const hidden = spoken === null ? undefined : "true";
  const tone = problem ? "text-danger" : stopped || past ? "text-ink-muted" : "";

  return h.span
    .key(reading)
    .attr("title", title)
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
          "flex items-baseline justify-between gap-2 max-md:gap-1 max-md:flex-wrap " +
            (compact ? "@max-machines:mb-1" : "@max-[64rem]:mb-1.5"),
        )
        .children(
          h.span
            .class("self-center text-ink-muted @md:hidden max-md:hidden")
            .children(Icon(h, readingIcons[reading], "size-3.75")),
          h.span
            .class("text-ink-muted md:@max-md:sr-only @machines:sr-only max-md:text-xs")
            .children(readingLabel(h, reading)),
          share === null
            ? missingReading(h, unread)
            : h.span
                .class(
                  "flex items-center gap-1 font-semibold tabular-nums @machines:text-[0.9375rem] " +
                    tone,
                )
                .children(
                  problem && Icon(h, TriangleAlert, "size-3.5"),
                  stopped && Icon(h, Pause, "size-3.5"),
                  h.span.attr("aria-hidden", hidden).children(percent.format(share)),
                  spoken !== null && h.span.class("sr-only").children(spoken),
                  problem && h.span.class("sr-only").children("nearly full"),
                  stopped && h.span.class("sr-only").children(`, ${notUpdating.toLowerCase()}`),
                ),
        ),
      share !== null &&
        Gauge(h, {
          share,
          problem,
          ...((stopped || past) && { fill: "fill-ink-muted opacity-50" }),
        }),
      amount !== null &&
        (keepsAmount || !compact) &&
        h.span
          .attr("aria-hidden", hidden)
          .class(
            "col-span-2 truncate text-[0.8125rem] leading-snug text-ink-muted tabular-nums @max-machines:mt-1 " +
              (keepsAmount ? "block" : "hidden @min-[64rem]:block"),
          )
          .children(amount),
    );
}

export function capacityCell<M>(h: Html.H<M>, reading: ReadingMetric, amount: string) {
  return h.span
    .key(reading)
    .class(overviewCell + "col-span-2 text-[0.8125rem] text-ink-muted @max-machines:self-start")
    .children(h.span.class("block @machines:sr-only").children(readingLabel(h, reading)), amount);
}

function rememberedCell<M>(
  h: Html.H<M>,
  machine: Machine,
  { reading, compact }: { readonly reading: ReadingMetric; readonly compact: boolean },
) {
  const capacity = describeCapacity(machine, reading);

  if (capacity !== null) {
    return capacityCell(h, reading, capacity);
  }

  const disk = reading === "disk" ? shownDiskOf(machine) : null;

  return ReadingCell(h, {
    reading,
    compact,
    share: disk && diskShare(disk),
    unread: unreadNote(machine),
    amount: disk && describeReadingAmount(machine, reading),
    keepsAmount: disk !== null && disk.name !== null,
    past: true,
    ...(disk && { title: "When last online" }),
  });
}

export function MachineReadingCell<M>(
  h: Html.H<M>,
  {
    machine,
    ...options
  }: Omit<Parameters<typeof ReadingCell>[1], "unread" | "amount"> & { readonly machine: Machine },
) {
  const { reading, share, stopped = false } = options;

  if (machine.connection._tag !== "Online") {
    return rememberedCell(h, machine, options);
  }

  return ReadingCell(h, {
    ...options,
    unread: unreadNote(machine),
    amount: share === null ? null : stopped ? notUpdating : describeReadingAmount(machine, reading),
  });
}
