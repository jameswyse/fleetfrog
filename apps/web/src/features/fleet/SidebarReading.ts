import { Schema } from "effect";
import { Component } from "effect/ui";
import { Html } from "effect/ui/html";
import { Pause } from "lucide";

import { Icon } from "#/ui/Icon.ts";
import { Machine } from "@fleetfrog/protocol/domain/fleet";

import { Gauge } from "./Gauge.ts";
import { describeLiveReading, WatchedReadings } from "./liveReadings.ts";
import { notUpdating } from "./ReadingCell.ts";
import { readingIcons, readingLabels } from "./readingLabels.ts";
import { percent } from "./systemFormat.ts";

import type { ReadingMetric } from "./readingSeries.ts";

export function SidebarReading<M>(
  h: Html.H<M>,
  {
    reading,
    share,
    spoken,
    problem = false,
    stopped = false,
    title,
  }: {
    readonly reading: ReadingMetric;
    readonly share: number | null;
    readonly spoken: string;
    readonly problem?: boolean;
    readonly stopped?: boolean;
    readonly title?: string | undefined;
  },
) {
  const tone = problem ? "text-danger" : stopped ? "text-ink-muted" : "";
  const status = stopped ? `, ${notUpdating.toLowerCase()}` : "";

  return h.span
    .key(reading)
    .class("grid gap-1")
    .attr("title", stopped ? notUpdating : title)
    .children(
      h.span
        .class("flex items-center gap-1.5 text-xs font-medium tabular-nums " + tone)
        .children(
          Icon(
            h,
            stopped ? Pause : readingIcons[reading],
            "size-3.25 " + (problem ? "" : "text-ink-muted"),
          ),
          h.span.class("sr-only").children(`${readingLabels[reading]} ${spoken}${status}, `),
          h.span.attr("aria-hidden", "true").children(share === null ? "–" : percent.format(share)),
        ),
      Gauge(h, {
        share: share ?? 0,
        problem,
        ticks: false,
        ...(stopped && { fill: "fill-ink-muted opacity-50" }),
      }),
    );
}

export const LiveSidebarReading = Html.component({
  name: "LiveSidebarReading",
  props: Schema.Struct({
    machine: Machine,
    reading: Schema.Literals(["cpu", "memory"]),
    live: Schema.Boolean,
  }),
  model: Schema.Null,
  message: Schema.Never,
  queries: {
    readings: {
      query: WatchedReadings,
      args: ({ props: { live } }) => (live ? {} : undefined),
    },
  },
})
  .make({
    init: () => null,
    update: () => null,
    view: (h) => {
      const { machine, reading } = h.props;
      const { share, stopped, spoken } = describeLiveReading(h.queries.readings, machine, reading);

      return SidebarReading(h, { reading, share, stopped, spoken });
    },
  })
  .pipe(Component.provide(WatchedReadings.layer));
