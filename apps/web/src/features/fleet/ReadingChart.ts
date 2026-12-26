import { DateTime } from "effect";
import { Mount } from "effect/ui";

import { followPointer } from "#/ui/followPointer.ts";

import { linePaints } from "./readingLabels.ts";
import { describeValues, formatReading, readingScale } from "./readingScale.ts";
import { pointNear, readingSeries, unbrokenRuns, valuesByLine } from "./readingSeries.ts";

import type { Html } from "effect/ui/html";

import type { ReadingRange } from "@fleetfrog/protocol/domain/machineReading";
import type { ChartedMetric } from "@fleetfrog/protocol/domain/preferences";

import type { MachineHistory } from "./machineHistory.ts";
import type { ReadingScale } from "./readingScale.ts";
import type { ReadingPoint } from "./readingSeries.ts";

const width = 600;
const height = 140;

const timeLabels = {
  hour: ["1 h ago", "30 min ago"],
  day: ["24 h ago", "12 h ago"],
  week: ["7 days ago", "3½ days ago"],
} satisfies Record<ReadingRange, readonly [string, string]>;

const timeFormats = {
  hour: new Intl.DateTimeFormat(undefined, { timeStyle: "short" }),
  day: new Intl.DateTimeFormat(undefined, { timeStyle: "short" }),
  week: new Intl.DateTimeFormat(undefined, {
    weekday: "short",
    hour: "numeric",
    minute: "2-digit",
  }),
} satisfies Record<ReadingRange, Intl.DateTimeFormat>;

type Place = readonly [across: number, down: number];

const x = ([across]: Place) => (across * width).toFixed(1);
const y = ([, down]: Place) => (down * height).toFixed(1);

function placeOn({ lowest, highest }: ReadingScale, line: number) {
  return ({ position, values }: ReadingPoint): Place => [
    position,
    (highest - (values[line] ?? lowest)) / (highest - lowest),
  ];
}

function path(run: ReadonlyArray<Place>) {
  const [first] = run;

  return run.length === 1 && first
    ? `M${x(first)} ${y(first)}h0`
    : run.map((place, index) => `${index === 0 ? "M" : "L"}${x(place)} ${y(place)}`).join("");
}

function area(run: ReadonlyArray<Place>) {
  const [first] = run;
  const last = run.at(-1);

  return first && last ? `${path(run)}L${x(last)} ${height}L${x(first)} ${height}Z` : "";
}

export const formatTime = ({ at }: ReadingPoint, range: ReadingRange) =>
  timeFormats[range].format(DateTime.toDate(at));

function describeReading(metric: ChartedMetric, point: ReadingPoint, range: ReadingRange) {
  return `${describeValues(metric, point.values)} at ${formatTime(point, range)}`;
}

function summarise(metric: ChartedMetric, points: ReadonlyArray<ReadingPoint>) {
  const each = (pick: (values: ReadonlyArray<number>) => number) =>
    describeValues(metric, valuesByLine(points).map(pick));

  const latest = points.at(-1)?.values ?? [];

  return `lowest ${each((values) => Math.min(...values))}; highest ${each((values) => Math.max(...values))}; latest ${describeValues(metric, latest)}`;
}

function percentage(share: number) {
  return `${(share * 100).toFixed(2)}%`;
}

function Marker<M>(h: Html.H<M>, places: ReadonlyArray<Place>, { guide }: { guide: boolean }) {
  const across = percentage(places[0]?.[0] ?? 0);

  return h.svg
    .key(guide ? "cursor" : "latest")
    .attrs({ "aria-hidden": "true" })
    .class("pointer-events-none absolute inset-0 size-full overflow-visible")
    .children(
      guide &&
        h.line
          .attrs({ x1: across, x2: across, y1: "0", y2: "100%" })
          .class("stroke-ink-muted stroke-1"),
      ...places.map(([, down], line) =>
        h.circle
          .key(String(line))
          .attrs({ cx: across, cy: percentage(down), r: "4.5" })
          .class(
            (guide && places.length === 1 ? "fill-ink" : (linePaints[line]?.fill ?? "")) +
              " stroke-surface stroke-2",
          ),
      ),
    );
}

interface NewestReading {
  readonly values: ReadonlyArray<number>;
  readonly topSpeed: number;
}

export function ReadingChart<M>(
  h: Html.H<M>,
  options: {
    readonly history: MachineHistory;
    readonly newest: NewestReading | null;
    readonly metric: ChartedMetric;
    readonly label: string;
    readonly cursor: number | null;
    readonly onPoint: (position: number | null) => M;
  },
) {
  const { history, newest, metric, label, cursor, onPoint } = options;
  const { range } = history;
  const points = readingSeries(history, metric);
  const latest = points.at(-1);
  const pointed = cursor === null ? null : pointNear(points, cursor, range);
  const lastIndex = points.length - 1;
  const [start, middle] = timeLabels[range];

  if (latest === undefined) {
    return h.p
      .class("grid min-h-42 place-items-center text-ink-muted")
      .children("No readings from this time.");
  }

  const drawn =
    newest === null || newest.values.length === 0
      ? points
      : [...points, { at: history.until, position: 1, values: newest.values }];

  const scale = readingScale(metric, [
    ...drawn.flatMap(({ values }) => values),
    ...(newest !== null && metric === "network" ? [newest.topSpeed] : []),
  ]);

  const runs = unbrokenRuns(drawn, range);
  const lines = latest.values.map((_, line) => placeOn(scale, line));
  const { lowest, highest } = scale;
  const filled = lines.length === 1 && lowest === 0;

  return h.div
    .class(
      "grid grid-cols-[3.25rem_minmax(0,1fr)] gap-x-2 gap-y-2 text-xs text-ink-muted tabular-nums",
    )
    .children(
      h.div
        .attr("aria-hidden", "true")
        .class("-my-2 flex flex-col justify-between text-end")
        .children(
          [highest, (highest + lowest) / 2, lowest].map((value) =>
            h.span
              .key(String(value))
              .class("whitespace-nowrap")
              .children(formatReading[metric](value, highest)),
          ),
        ),
      h.div
        .class(
          "relative min-h-36 touch-pan-y rounded-sm outline-offset-4 outline-accent has-[:focus-visible]:outline-2",
        )
        .onMount(followPointer().pipe(Mount.map(onPoint)))
        .children(
          h.svg
            .attrs({
              viewBox: `0 0 ${width} ${height}`,
              preserveAspectRatio: "none",
              role: "img",
              "aria-label": `${label} since ${start}: ${summarise(metric, points)}`,
            })
            .class("absolute inset-0 size-full overflow-visible")
            .children(
              h.path
                .attr("d", `M0 0H${width}M0 ${height / 2}H${width}M0 ${height}H${width}`)
                .class("fill-none stroke-line stroke-1 [vector-effect:non-scaling-stroke]"),
              filled &&
                h.path
                  .key("area")
                  .attr("d", runs.map((run) => area(run.map(placeOn(scale, 0)))).join(""))
                  .class("fill-clean opacity-10"),
              ...lines.map((place, line) =>
                h.path
                  .key(String(line))
                  .attrs({
                    d: runs.map((run) => path(run.map(place))).join(""),
                    "stroke-linecap": "round",
                    "stroke-linejoin": "round",
                  })
                  .class(
                    `fill-none stroke-2 [vector-effect:non-scaling-stroke] ${linePaints[line]?.stroke ?? ""}`,
                  ),
              ),
            ),
          Marker(
            h,
            lines.map((place) => place(drawn.at(-1) ?? latest)),
            { guide: false },
          ),
          pointed !== null &&
            Marker(
              h,
              lines.map((place) => place(pointed)),
              { guide: true },
            ),
          h.input
            .attrs({
              type: "range",
              min: "0",
              max: String(lastIndex),
              step: "1",
              "aria-label": `${label} over time`,
              "aria-valuetext": describeReading(metric, pointed ?? latest, range),
            })
            .value(String(pointed === null ? lastIndex : points.indexOf(pointed)))
            .on("focus", onPoint(latest.position))
            .on("blur", onPoint(null))
            .on("input", ({ value }) => onPoint(points[Number(value)]?.position ?? null))
            .class("pointer-events-none absolute inset-0 size-full opacity-0"),
        ),
      h.div
        .attr("aria-hidden", "true")
        .class("col-start-2 flex justify-between max-xs:[&>:nth-child(2)]:hidden")
        .children([start, middle, "Now"].map((text) => h.span.key(text).children(text))),
    );
}
