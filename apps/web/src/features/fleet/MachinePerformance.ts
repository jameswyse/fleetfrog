import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { TriangleAlert } from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { loadedValue } from "#/rpc/keepLoaded.ts";
import { Button } from "#/ui/Button.ts";
import { Icon } from "#/ui/Icon.ts";
import { PanelLoading } from "#/ui/Loading.ts";
import { RefreshNotice } from "#/ui/RefreshNotice.ts";
import { Machine } from "@fleetfrog/protocol/domain/fleet";
import { ReadingRange } from "@fleetfrog/protocol/domain/machineReading";

import { currentReadings, isNearlyFull } from "./fleetView.ts";
import { Gauge } from "./Gauge.ts";
import { ReadMachineHistory, refreshMachineHistory } from "./machineHistory.ts";
import { describeReading, ReadingChart } from "./ReadingChart.ts";
import { readingIcons, readingLabels } from "./readingLabels.ts";
import { pointNear, ReadingMetric, readingMetrics, readingSeries } from "./readingSeries.ts";
import { describeReadingAmount, formatLoad, freeSpace, percent } from "./systemFormat.ts";

import type { SystemUsage } from "@fleetfrog/protocol/domain/machine";

import type { MachineHistory } from "./machineHistory.ts";

const Message = UiSchema.TaggedEnum({
  ChoseMetric: { metric: ReadingMetric },
  ChoseRange: { range: ReadingRange },
  Pointed: { position: Schema.NullOr(Schema.Finite) },
  Retried: {},
});
type Message = typeof Message.Type;

const defaultMetric = "cpu";
const defaultRange = "hour";

const rangeLabels = [
  ["hour", "1 h", "Last hour"],
  ["day", "24 h", "Last 24 hours"],
  ["week", "7 d", "Last 7 days"],
] as const;

const peakLabels = {
  hour: "Peak",
  day: "Peak 10-minute average",
  week: "Peak hourly average",
} satisfies Record<ReadingRange, string>;

function metricButton(
  h: Html.H<Message>,
  machine: Machine,
  { metric, chosen }: { metric: ReadingMetric; chosen: boolean },
) {
  const { [metric]: share } = currentReadings(machine);
  const problem = metric === "disk" && isNearlyFull(share);

  return h.button
    .key(metric)
    .attrs({ type: "button", "aria-pressed": chosen ? "true" : "false" })
    .on("click", Message.ChoseMetric({ metric }))
    .class(
      "grid min-h-17 content-center gap-2 rounded-lg px-3 py-2.5 text-start hover:bg-fill-hover/60 aria-pressed:bg-fill-hover",
    )
    .children(
      h.span
        .class("flex items-center gap-2.5")
        .children(
          Icon(h, readingIcons[metric], "text-ink-muted"),
          h.span.class("shrink-0 text-[0.9375rem] font-semibold").children(readingLabels[metric]),
          h.span
            .class("min-w-0 truncate text-[0.8125rem] text-ink-muted")
            .children(describeReadingAmount(machine, metric)),
          h.span
            .class(
              "ms-auto inline-flex shrink-0 items-center gap-1 text-[0.9375rem] font-semibold tabular-nums " +
                (problem ? "text-danger" : ""),
            )
            .children(
              problem && Icon(h, TriangleAlert, "size-3.5"),
              share === null
                ? h.span.class("font-normal text-ink-muted").children("–")
                : percent.format(share),
            ),
        ),
      Gauge(h, { share: share ?? 0, problem, ticks: false }),
    );
}

function rangeButtons(h: Html.H<Message>, chosen: ReadingRange) {
  return h.div
    .attrs({ role: "group", "aria-label": "Time range" })
    .class("flex rounded-md bg-fill p-0.5 whitespace-nowrap")
    .children(
      rangeLabels.map(([range, text, name]) =>
        h.button
          .key(range)
          .attrs({
            type: "button",
            "aria-pressed": range === chosen ? "true" : "false",
            "aria-label": `${text}, ${name.toLowerCase()}`,
          })
          .on("click", Message.ChoseRange({ range }))
          .class(
            "min-h-7 rounded border pointer-coarse:min-h-9 pointer-coarse:min-w-11 border-transparent px-2.5 text-[0.8125rem] font-medium text-ink-muted hover:text-ink aria-pressed:border-line aria-pressed:bg-surface aria-pressed:text-ink aria-pressed:shadow-xs",
          )
          .children(text),
      ),
    );
}

function readout(history: MachineHistory, metric: ReadingMetric, cursor: number | null) {
  const points = readingSeries(history, metric);

  if (cursor !== null) {
    const pointed = pointNear(points, cursor, history.range);

    return pointed === null ? "No reading" : describeReading(pointed, history.range);
  }

  return points.length === 0
    ? ""
    : `${peakLabels[history.range]} ${percent.format(Math.max(...points.map(({ share }) => share)))}`;
}

function figure(h: Html.H<Message>, text: string) {
  return h.span.class("font-medium text-ink tabular-nums").children(text);
}

function loadAverages(h: Html.H<Message>, [one, five, fifteen]: SystemUsage["loadAverage"]) {
  return [
    h.span.children("Load average"),
    ...[["1 min", one] as const, ["5 min", five] as const, ["15 min", fifteen] as const].map(
      ([window, load]) =>
        h.span
          .key(window)
          .class("whitespace-nowrap")
          .children(window, " ", figure(h, formatLoad(load))),
    ),
  ];
}

function freeFigure(h: Html.H<Message>, machine: Machine, metric: "memory" | "disk") {
  const space = freeSpace(machine, metric);

  return (
    space &&
    h.span.children(
      figure(h, space.free),
      " free",
      space.where && " " + space.where,
      space.purgeable && `, including ${space.purgeable} macOS can purge`,
    )
  );
}

function footnote(h: Html.H<Message>, machine: Machine, metric: ReadingMetric) {
  return h.p
    .class(
      "flex min-h-5 flex-wrap content-start gap-x-4 text-[0.8125rem] leading-5 text-ink-muted @max-[28rem]:min-h-10",
    )
    .children(
      metric === "cpu"
        ? machine.usage && loadAverages(h, machine.usage.loadAverage)
        : freeFigure(h, machine, metric),
    );
}

function missingHistory(h: Html.H<Message>, machine: Machine, failed: boolean) {
  if (machine.usage === null) {
    return "No readings yet. They arrive once a minute while the machine is online.";
  }

  return failed
    ? [
        h.p.attr("role", "alert").children("Unable to load the history."),
        Button(h, { onPress: Message.Retried() }).children("Try again"),
      ]
    : PanelLoading(h, "Loading the history…", "");
}

export const MachinePerformance = Html.component({
  name: "MachinePerformance",
  props: Schema.Struct({ route: AppRoute.subset(["Machine"]), machine: Machine }),
  model: Schema.Struct({
    cursor: Schema.NullOr(Schema.Finite),
  }),
  message: Message,
  queries: {
    history: {
      query: ReadMachineHistory,
      args: ({ props: { machine, route } }) =>
        machine.usage === null
          ? undefined
          : {
              machineId: machine.id,
              range: route.search.range ?? defaultRange,
            },
    },
  },
})
  .make({
    init: () => ({ cursor: null }),
    update: {
      ChoseMetric: ($, { metric }) =>
        $.run(
          Router.patchSearch(AppRoute, $.props.route, {
            metric: metric === defaultMetric ? undefined : metric,
          }).pipe(Command.asNoop),
        ),
      ChoseRange: ($, { range }) =>
        $.evolve({ cursor: null }).run(
          Router.patchSearch(AppRoute, $.props.route, {
            range: range === defaultRange ? undefined : range,
          }).pipe(Command.asNoop),
        ),
      Pointed: ($, { position }) => $.evolve({ cursor: position }),
      Retried: ($) => $.run(refreshMachineHistory.make({})),
    },
    view: (h, { cursor }) => {
      const { machine, route } = h.props;
      const { metric = defaultMetric, range = defaultRange } = route.search;
      const result = h.queries.history;
      const history = loadedValue(result);
      const label = readingLabels[metric];

      return h.section
        .attr("aria-label", "Performance")
        .class(
          "grid gap-x-7 gap-y-3 rounded-xl border border-line bg-surface p-2 sm:p-3.5 @min-[52rem]:grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)]",
        )
        .children(
          h.div
            .attrs({ role: "group", "aria-label": "Show in chart" })
            .class("grid content-stretch gap-1")
            .children(
              readingMetrics.map((item) =>
                metricButton(h, machine, { metric: item, chosen: item === metric }),
              ),
            ),
          h.div.class("flex min-w-0 flex-col gap-4 px-2 py-1.5 sm:ps-0 sm:pe-3").children(
            h.div
              .class(
                "flex justify-between gap-x-3 gap-y-2 @max-[30rem]:flex-col @max-[30rem]:items-start @min-[30rem]:items-center",
              )
              .children(
                h.h3
                  .class(
                    "flex items-baseline gap-x-2 text-[0.9375rem] font-semibold whitespace-nowrap @max-[21rem]:flex-col",
                  )
                  .children(
                    label,
                    h.span
                      .class(
                        "text-[0.8125rem] @max-[21rem]:min-h-[1lh] font-normal text-ink-muted tabular-nums",
                      )
                      .children(history && readout(history, metric, cursor)),
                  ),
                rangeButtons(h, range),
              ),
            history !== null
              ? h.div
                  .attr("aria-busy", history.range === range ? undefined : "true")
                  .class("transition-opacity aria-busy:opacity-50")
                  .children(
                    ReadingChart(h, {
                      history,
                      metric,
                      label,
                      problem: metric === "disk" && isNearlyFull(currentReadings(machine).disk),
                      cursor,
                      onPoint: (position) => Message.Pointed({ position }),
                    }),
                  )
              : h.div
                  .class("grid min-h-42 place-items-center content-center gap-3 text-ink-muted")
                  .children(
                    missingHistory(h, machine, AsyncResult.isFailure(result) && !result.waiting),
                  ),
            footnote(h, machine, metric),
            RefreshNotice(h, {
              subject: "the chart",
              results: [result],
              onRetry: Message.Retried(),
            }),
          ),
        );
    },
  })
  .pipe(Component.provide(ReadMachineHistory.layer));
