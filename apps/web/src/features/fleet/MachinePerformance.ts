import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { ToastProvider } from "effect/ui/kit";
import { Gpu, Pause } from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { loadedValue } from "#/rpc/keepLoaded.ts";
import { Button } from "#/ui/Button.ts";
import { Gauge } from "#/ui/Gauge.ts";
import { Icon } from "#/ui/Icon.ts";
import { PanelLoading } from "#/ui/Loading.ts";
import { RefreshNotice } from "#/ui/RefreshNotice.ts";
import { SaveState } from "#/ui/SaveState.ts";
import { Machine } from "@fleetfrog/protocol/domain/fleet";
import { ReadingRange } from "@fleetfrog/protocol/domain/machineReading";
import { ChartedMetric, chartedMetrics } from "@fleetfrog/protocol/domain/preferences";

import { CurrentPreferences } from "../preferences/PreferencesService.ts";
import { SavePreference } from "../preferences/SavePreference.ts";
import { viewSaveNotice } from "../preferences/viewSaveNotice.ts";
import { currentUsage, currentValues } from "./fleetView.ts";
import { liveReadingOf, WatchedReadings, withLiveReading } from "./liveReadings.ts";
import { ReadMachineHistory, refreshMachineHistory } from "./machineHistory.ts";
import { notUpdating } from "./ReadingCell.ts";
import { formatTime, ReadingChart } from "./ReadingChart.ts";
import { linePaints, networkDirections, readingIcons, readingLabels } from "./readingLabels.ts";
import { readingFormat, type ReadingFormat } from "./readingScale.ts";
import { defaultReadingRange, pointNear, readingSeries, valuesByLine } from "./readingSeries.ts";
import {
  describeReadingAmount,
  formatLoad,
  formatSpeed,
  freeMemory,
  percent,
} from "./systemFormat.ts";

import type { SystemUsage } from "@fleetfrog/protocol/domain/machine";
import type { MachineView } from "@fleetfrog/protocol/domain/preferences";

import type { MachineHistory } from "./machineHistory.ts";

const Message = UiSchema.TaggedEnum({
  ChoseMetric: { metric: ChartedMetric },
  ChoseRange: { range: ReadingRange },
  Pointed: { position: Schema.NullOr(Schema.Finite) },
  FinishedSave: { state: SaveState },
  Retried: {},
});
type Message = typeof Message.Type;

const defaultMetric = "cpu";

const rangeLabels = [
  ["hour", "1 h", "Last hour"],
  ["day", "24 h", "Last 24 hours"],
  ["week", "7 d", "Last 7 days"],
] as const;

const peakLabels = {
  hour: "Peak minute",
  day: "Peak 10-min average",
  week: "Peak hourly average",
} satisfies Record<ReadingRange, string>;

function shownMetrics({ usage }: Machine) {
  return chartedMetrics.filter(
    (metric) =>
      (metric !== "network" || usage?.networkSpeed !== undefined) &&
      (metric !== "temperature" || usage?.cpuCelsius !== undefined),
  );
}

function networkFigures(h: Html.H<Message>, values: ReadonlyArray<number>) {
  return h.span.class("flex flex-wrap justify-end gap-x-3.5").children(
    networkDirections.map(({ name, arrow }, line) =>
      h.span
        .key(name)
        .class("flex items-center gap-1 whitespace-nowrap")
        .children(
          Icon(h, arrow, "size-3.5 text-ink-muted"),
          h.span.class("min-w-18 text-end").children(formatSpeed(values[line] ?? 0)),
        ),
    ),
  );
}

function currentFigure(h: Html.H<Message>, format: ReadingFormat, values: ReadonlyArray<number>) {
  const [value] = values;

  if (value === undefined) {
    return h.span.class("font-normal text-ink-muted").children("–");
  }

  return format.metric === "network" ? networkFigures(h, values) : format.value(value);
}

function spokenFigure(stored: Machine, format: ReadingFormat, stopped: boolean) {
  const { metric } = format;
  const values = currentValues(stored, metric);
  const isShare = metric === "cpu" || metric === "memory";
  const amount = isShare ? describeReadingAmount(stored, metric) : null;

  return [
    values.length === 0 ? "No reading" : format.describe(values),
    ...(amount === null ? [] : [amount]),
    ...(stopped ? [notUpdating.toLowerCase()] : []),
  ].join(", ");
}

function metricButton(
  h: Html.H<Message>,
  { stored, machine }: { readonly stored: Machine; readonly machine: Machine },
  { format, chosen, stopped }: { format: ReadingFormat; chosen: boolean; stopped: boolean },
) {
  const { metric } = format;
  const values = currentValues(machine, metric);
  const isShare = metric === "cpu" || metric === "memory";

  return h.button
    .key(metric)
    .attrs({ type: "button", "aria-pressed": chosen ? "true" : "false" })
    .on("click", Message.ChoseMetric({ metric }))
    .class(
      "grid min-h-17 content-center gap-2 rounded-lg px-3 py-2.5 text-start max-xs:grid-cols-1 max-xs:px-1.5 hover:bg-fill-hover/60 aria-pressed:bg-fill-hover",
    )
    .children(
      h.span.class("flex items-center gap-2.5 max-xs:flex-wrap max-xs:gap-y-0").children(
        Icon(h, readingIcons[metric], "text-ink-muted"),
        h.span
          .class("shrink-0 text-[0.9375rem] font-semibold max-xs:shrink")
          .children(readingLabels[metric]),
        isShare &&
          h.span
            .attr("aria-hidden", "true")
            .class("min-w-0 truncate text-[0.8125rem] text-ink-muted tabular-nums")
            .children(stopped ? notUpdating : describeReadingAmount(machine, metric)),
        h.span.class("sr-only").children(` ${spokenFigure(stored, format, stopped)}`),
        h.span
          .attr("aria-hidden", "true")
          .class(
            (metric === "network" ? "" : "shrink-0 ") +
              "ms-auto flex items-center gap-1 text-[0.9375rem] font-semibold tabular-nums " +
              (stopped ? "text-ink-muted" : ""),
          )
          .children(
            stopped && Icon(h, Pause, "size-3.5 shrink-0"),
            currentFigure(h, format, values),
          ),
      ),
      isShare &&
        Gauge(h, {
          share: values[0] ?? 0,
          problem: false,
          ticks: false,
          ...(stopped && { fill: "fill-ink-muted opacity-50" }),
        }),
    );
}

function rangeButtons(h: Html.H<Message>, chosen: ReadingRange) {
  return h.div
    .attrs({ role: "group", "aria-label": "Time range" })
    .class("flex rounded-md bg-fill p-0.5 whitespace-nowrap max-xs:flex-wrap")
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

function shownReading(history: MachineHistory, metric: ChartedMetric, cursor: number | null) {
  const points = readingSeries(history, metric);

  if (cursor === null) {
    return points.length === 0
      ? null
      : {
          moment: peakLabels[history.range],
          values: valuesByLine(points).map((values) => Math.max(...values)),
        };
  }

  const pointed = pointNear(points, cursor, history.range);

  return pointed && { moment: formatTime(pointed, history.range), values: pointed.values };
}

function readout(history: MachineHistory, format: ReadingFormat, cursor: number | null) {
  const { metric } = format;

  if (metric === "network") {
    return "";
  }

  const shown = shownReading(history, metric, cursor);

  if (shown === null) {
    return cursor === null ? "" : "No reading";
  }

  const { moment, values } = shown;
  const described = format.describe(values);

  return cursor === null ? `${moment} ${described}` : `${described} at ${moment}`;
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

function networkLegend(h: Html.H<Message>, history: MachineHistory | null, cursor: number | null) {
  const shown = history && shownReading(history, "network", cursor);

  return [
    (shown !== null || cursor !== null) &&
      h.span.key("moment").children(shown?.moment ?? "No reading"),
    ...networkDirections.map(({ name, label }, line) => {
      const value = shown?.values[line];

      return h.span
        .key(name)
        .class("flex items-center gap-1.5 whitespace-nowrap")
        .children(
          h.span
            .attr("aria-hidden", "true")
            .class(`w-3.5 border-t-2 ${linePaints[line]?.swatch ?? ""}`),
          label,
          value !== undefined && figure(h, formatSpeed(value)),
        );
    }),
  ];
}

function footnote(
  h: Html.H<Message>,
  machine: Machine,
  shown: {
    readonly metric: ChartedMetric;
    readonly history: MachineHistory | null;
    readonly cursor: number | null;
  },
) {
  const free = freeMemory(machine);

  switch (shown.metric) {
    case "cpu":
      return machine.usage && loadAverages(h, machine.usage.loadAverage);
    case "memory":
      return free !== null && h.span.children(figure(h, free), " free");
    case "network":
      return networkLegend(h, shown.history, shown.cursor);
    case "temperature":
      return null;

    default: {
      const _exhaustive: never = shown.metric;

      return _exhaustive;
    }
  }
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

function remember(machine: MachineView) {
  return Command.map(SavePreference.make({ patch: { machine } }), (state) =>
    Message.FinishedSave({ state }),
  );
}

export const MachinePerformance = Html.component({
  name: "MachinePerformance",
  props: Schema.Struct({ route: AppRoute.subset(["Machine"]), machine: Machine }),
  model: Schema.Struct({
    cursor: Schema.NullOr(Schema.Finite),
  }),
  message: Message,
  reads: { toasts: { provider: ToastProvider, optional: true } },
  queries: {
    preferences: { query: CurrentPreferences, args: () => ({}) },
    history: {
      query: ReadMachineHistory,
      args: ({ props: { machine, route } }) =>
        machine.usage === null
          ? undefined
          : {
              machineId: machine.id,
              range: route.search.range ?? defaultReadingRange,
            },
    },
    readings: { query: WatchedReadings, args: () => ({}) },
  },
})
  .make({
    init: () => ({ cursor: null }),
    update: {
      ChoseMetric: ($, { metric }) =>
        $.run(
          Router.patchSearch(AppRoute, $.props.route, { metric }).pipe(Command.asNoop),
          remember({ metric }),
        ),
      ChoseRange: ($, { range }) =>
        $.evolve({ cursor: null }).run(
          Router.patchSearch(AppRoute, $.props.route, { range }).pipe(Command.asNoop),
          remember({ range }),
        ),
      Pointed: ($, { position }) => $.evolve({ cursor: position }),
      FinishedSave: ($, { state }) => $.send(ToastProvider, viewSaveNotice("machine", state)),
      Retried: ($) => $.run(refreshMachineHistory.make({})),
    },
    view: (h, { cursor }) => {
      const { route } = h.props;
      const live = liveReadingOf(h.queries.readings, h.props.machine.id);
      const stopped = live?.stopped ?? false;
      const machine = withLiveReading(h.props.machine, live);
      const { range = defaultReadingRange } = route.search;
      const metrics = shownMetrics(h.props.machine);
      const metric = metrics.find((item) => item === route.search.metric) ?? defaultMetric;
      const result = h.queries.history;
      const history = loadedValue(result);
      const label = readingLabels[metric];
      const fahrenheit = loadedValue(h.queries.preferences)?.fahrenheit ?? false;
      const format = readingFormat(metric, { fahrenheit });
      const gpu = currentUsage(machine)?.gpuUsedShare;

      return h.section
        .attr("aria-label", "Performance")
        .class(
          "grid gap-x-7 gap-y-3 rounded-xl border border-line bg-surface p-2 sm:p-3.5 @min-[52rem]:grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)]",
        )
        .children(
          h.div.class("grid content-start gap-1").children(
            h.div
              .attrs({ role: "group", "aria-label": "Show in chart" })
              .class("grid content-start gap-1 max-xs:grid-cols-1")
              .children(
                metrics.map((item) =>
                  metricButton(
                    h,
                    { stored: h.props.machine, machine },
                    {
                      format: readingFormat(item, { fahrenheit }),
                      chosen: item === metric,
                      stopped,
                    },
                  ),
                ),
              ),
            gpu !== undefined &&
              h.p
                .class(
                  "flex items-center gap-2.5 px-3 py-2.5 text-[0.9375rem] font-semibold max-xs:px-1.5",
                )
                .children(
                  Icon(h, Gpu, "text-ink-muted"),
                  "GPU use",
                  h.span
                    .class(
                      "ms-auto flex items-center gap-1 tabular-nums " +
                        (stopped ? "text-ink-muted" : ""),
                    )
                    .children(
                      stopped && Icon(h, Pause, "size-3.5"),
                      stopped && h.span.class("sr-only").children(notUpdating),
                      percent.format(gpu),
                    ),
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
                    "flex items-baseline gap-x-2 text-[0.9375rem] font-semibold whitespace-nowrap max-xs:whitespace-normal @max-[21rem]:flex-col",
                  )
                  .children(
                    label,
                    h.span
                      .class(
                        "text-[0.8125rem] @max-[21rem]:min-h-[1lh] font-normal text-ink-muted tabular-nums",
                      )
                      .children(history && readout(history, format, cursor)),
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
                      newest:
                        history.range === "hour" && live !== null && !stopped
                          ? {
                              values: currentValues(machine, metric),
                              topSpeed: live.topSpeed.bytesPerSecond,
                            }
                          : null,
                      format,
                      label,
                      cursor,
                      onPoint: (position) => Message.Pointed({ position }),
                    }),
                  )
              : h.div
                  .class("grid min-h-42 place-items-center content-center gap-3 text-ink-muted")
                  .children(
                    missingHistory(h, machine, AsyncResult.isFailure(result) && !result.waiting),
                  ),
            h.p
              .class(
                "flex min-h-5 flex-wrap content-start text-[0.8125rem] leading-5 text-ink-muted " +
                  (metrics.includes("network")
                    ? "gap-x-3 @max-[32rem]:min-h-10 @max-[19rem]:min-h-15"
                    : "gap-x-4 @max-[28rem]:min-h-10"),
              )
              .children(footnote(h, machine, { metric, history, cursor })),
            RefreshNotice(h, {
              subject: "the chart",
              results: [result],
              onRetry: Message.Retried(),
            }),
          ),
        );
    },
  })
  .pipe(Component.provide([ReadMachineHistory.layer, WatchedReadings.layer, SavePreference.layer]));
