import { DateTime } from "effect";
import { Mount } from "effect/ui";

import { followPointer } from "#/ui/followPointer.ts";

import { pointNear, readingSeries, stepsIn, unbrokenRuns } from "./readingSeries.ts";
import { percent } from "./systemFormat.ts";

import type { Html } from "effect/ui/html";

import type { ReadingRange } from "@fleetfrog/protocol/domain/machineReading";

import type { MachineHistory } from "./machineHistory.ts";
import type { ReadingMetric, ReadingPoint } from "./readingSeries.ts";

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

const x = ({ position }: ReadingPoint) => (position * width).toFixed(1);
const y = ({ share }: ReadingPoint) => (height - share * height).toFixed(1);

function line(run: ReadonlyArray<ReadingPoint>) {
  const [first] = run;

  return run.length === 1 && first
    ? `M${x(first)} ${y(first)}h0`
    : run.map((point, index) => `${index === 0 ? "M" : "L"}${x(point)} ${y(point)}`).join("");
}

function area(run: ReadonlyArray<ReadingPoint>) {
  const [first] = run;
  const last = run.at(-1);

  return first && last ? `${line(run)}L${x(last)} ${height}L${x(first)} ${height}Z` : "";
}

export function describeReading({ share, at }: ReadingPoint, range: ReadingRange) {
  return `${percent.format(share)} at ${timeFormats[range].format(DateTime.toDate(at))}`;
}

function percentage(share: number) {
  return `${(share * 100).toFixed(2)}%`;
}

function Marker<M>(h: Html.H<M>, point: ReadingPoint, { guide }: { guide: boolean }) {
  return h.svg
    .key(guide ? "cursor" : "latest")
    .attrs({ "aria-hidden": "true" })
    .class("pointer-events-none absolute inset-0 size-full overflow-visible")
    .children(
      guide &&
        h.line
          .attrs({
            x1: percentage(point.position),
            x2: percentage(point.position),
            y1: "0",
            y2: "100%",
          })
          .class("stroke-ink-muted stroke-1"),
      h.circle
        .attrs({
          cx: percentage(point.position),
          cy: percentage(1 - point.share),
          r: "4.5",
        })
        .class((guide ? "fill-ink" : "fill-(--reading)") + " stroke-surface stroke-2"),
    );
}

export function ReadingChart<M>(
  h: Html.H<M>,
  options: {
    readonly history: MachineHistory;
    readonly metric: ReadingMetric;
    readonly label: string;
    readonly problem: boolean;
    readonly cursor: number | null;
    readonly onPoint: (position: number | null) => M;
  },
) {
  const { history, metric, label, problem, cursor, onPoint } = options;
  const { range } = history;
  const points = readingSeries(history, metric);
  const steps = stepsIn(range);
  const latest = points.at(-1);
  const pointed = cursor === null ? null : pointNear(points, cursor, range);
  const [start, middle] = timeLabels[range];

  if (latest === undefined) {
    return h.p
      .class("grid min-h-40 place-items-center text-ink-muted")
      .children("No readings from this time.");
  }

  const shares = points.map(({ share }) => share);
  const runs = unbrokenRuns(points, range);

  return h.div
    .class(
      "grid grid-cols-[2.25rem_minmax(0,1fr)] gap-x-2 gap-y-2 text-xs text-ink-muted tabular-nums " +
        (problem ? "[--reading:var(--danger)]" : "[--reading:var(--clean)]"),
    )
    .children(
      h.div
        .attr("aria-hidden", "true")
        .class("-my-2 flex flex-col justify-between text-end")
        .children(["100%", "50%", "0%"].map((text) => h.span.key(text).children(text))),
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
              "aria-label": `${label} since ${start}: lowest ${percent.format(Math.min(...shares))}, highest ${percent.format(Math.max(...shares))}, latest ${percent.format(latest.share)}`,
            })
            .class("absolute inset-0 size-full overflow-visible")
            .children(
              h.path
                .attr("d", `M0 0H${width}M0 ${height / 2}H${width}M0 ${height}H${width}`)
                .class("fill-none stroke-line stroke-1 [vector-effect:non-scaling-stroke]"),
              h.path.attr("d", runs.map(area).join("")).class("fill-(--reading) opacity-10"),
              h.path
                .attrs({
                  d: runs.map(line).join(""),
                  "stroke-linecap": "round",
                  "stroke-linejoin": "round",
                })
                .class("fill-none stroke-(--reading) stroke-2 [vector-effect:non-scaling-stroke]"),
            ),
          Marker(h, latest, { guide: false }),
          pointed !== null && Marker(h, pointed, { guide: true }),
          h.input
            .attrs({
              type: "range",
              min: "0",
              max: String(steps),
              step: "1",
              "aria-label": `${label} over time`,
              "aria-valuetext":
                pointed === null
                  ? cursor === null
                    ? describeReading(latest, range)
                    : "No reading"
                  : describeReading(pointed, range),
            })
            .value(String(Math.round((cursor ?? 1) * steps)))
            .on("focus", onPoint(1))
            .on("blur", onPoint(null))
            .on("input", ({ value }) => onPoint(Number(value) / steps))
            .class("pointer-events-none absolute inset-0 size-full opacity-0"),
        ),
      h.div
        .attr("aria-hidden", "true")
        .class("col-start-2 flex justify-between")
        .children([start, middle, "Now"].map((text) => h.span.key(text).children(text))),
    );
}
