import { Mount } from "effect/ui";

import { followPointer } from "#/ui/followPointer.ts";
import { seriesPaint } from "#/ui/seriesColors.ts";

import { choiceLabel } from "../overview/filters/choiceLabel.ts";
import { AmountFigure } from "./AmountFigure.ts";
import { countLabelsThatFit } from "./countLabelsThatFit.ts";
import {
  amountText,
  axisText,
  describeDays,
  describeStart,
  groupFilterPicture,
  groupingLabels,
  groupName,
  measureLabels,
  shortStart,
} from "./usageLabels.ts";
import {
  breakdownCosts,
  roundedCosts,
  addAmounts,
  axisTop,
  chartUsage,
  labelledSlots,
} from "./usageView.ts";

import type { Html } from "effect/ui/html";

import type { UsageMeasure } from "@fleetfrog/protocol/domain/preferences";

import type { UsageNames } from "./usageLabels.ts";
import type { ChartSeries, ChartSlot, ChartStep, SeriesColors, UsagePeriod } from "./usageView.ts";

const stepLabels = {
  hour: "Hourly",
  day: "Daily",
  month: "Monthly",
} satisfies Record<ChartStep, string>;

const percentage = (part: number) => `${(part * 100).toFixed(3)}%`;

function seriesName(
  { ids }: ChartSeries,
  { by, names }: { by: UsagePeriod["by"]; names: UsageNames },
) {
  const [only = null] = ids;

  return ids.length === 1 ? groupName(by, only, names) : groupingLabels[by].others;
}

function gridLine<M>(h: Html.H<M>, y: string) {
  return h.line.key(y).attrs({ x1: "0", x2: "100%", y1: y, y2: y }).class("stroke-line stroke-1");
}

type PlotSeries = ChartSeries & { readonly striped?: boolean };

function bar<M>(
  h: Html.H<M>,
  options: {
    readonly slot: ChartSlot;
    readonly series: ReadonlyArray<PlotSeries>;
    readonly index: number;
    readonly count: number;
    readonly top: number;
  },
) {
  const { slot, series, index, count, top } = options;
  let below = 0;

  return (
    slot.total.value > 0 &&
    h.svg
      .key(slot.start)
      .attrs({ x: percentage(index / count), width: percentage(1 / count), height: "100%" })
      .class("overflow-visible")
      .children(
        slot.values.map(({ value }, position) => {
          if (value === 0) {
            return null;
          }

          below += value;

          return h.rect
            .key(String(position))
            .attrs({ y: percentage(1 - below / top), height: percentage(value / top) })
            .class(
              "[x:max(13%,calc(50%-3rem))] [width:min(74%,6rem)] stroke-surface stroke-1",
              series[position]?.striped
                ? "fill-[url(#usage-stripes)]"
                : seriesPaint(series[position]?.color ?? null).fill,
            );
        }),
      )
  );
}

function timeAxis<M>(
  h: Html.H<M>,
  options: {
    readonly slots: ReadonlyArray<ChartSlot>;
    readonly labelsThatFit: number | null;
    readonly onFit: (count: number) => M;
  },
) {
  const { slots, labelsThatFit, onFit } = options;
  const labels = slots.map(({ start }) => shortStart(start));
  const labelled = labelsThatFit === null ? [] : labelledSlots(slots.length, labelsThatFit);

  return h.svg
    .attr("aria-hidden", "true")
    .class("col-start-2 h-4 w-full overflow-visible")
    .onMount(countLabelsThatFit({ labels }).pipe(Mount.map(onFit)))
    .children(
      labelled.map((index) =>
        h.svgText
          .key(String(index))
          .attrs({
            x: percentage((index + 0.5) / slots.length),
            y: "12",
            "text-anchor": "middle",
          })
          .class("fill-ink-muted")
          .children(labels[index]),
      ),
    );
}

export function UsagePlot<M>(
  h: Html.H<M>,
  {
    measure,
    series,
    slots,
    pointed,
    label,
    labelsThatFit,
    onPoint,
    onFit,
    valueText,
    compact,
  }: {
    readonly measure: UsageMeasure;
    readonly series: ReadonlyArray<PlotSeries>;
    readonly slots: ReadonlyArray<ChartSlot>;
    readonly pointed: number | null;
    readonly label: string;
    readonly labelsThatFit: number | null;
    readonly onPoint: (position: number | null) => M;
    readonly onFit: (count: number) => M;
    readonly compact?: boolean;
    readonly valueText: string | undefined;
  },
) {
  const count = slots.length;
  const top = axisTop(Math.max(...slots.map(({ total }) => total.value)));

  return h.div
    .class(
      "grid flex-1 grid-cols-[max-content_minmax(0,1fr)] grid-rows-[minmax(0,1fr)_auto] gap-x-2.5 gap-y-2 text-xs text-ink-muted tabular-nums",
    )
    .children(
      h.div
        .attr("aria-hidden", "true")
        .class("-my-2 flex min-w-10 flex-col justify-between text-end")
        .children(
          [top, top / 2, 0].map((tick) =>
            h.span.key(String(tick)).children(axisText(measure, tick)),
          ),
        ),
      h.div
        .class(
          "relative touch-pan-y rounded-sm outline-offset-4 outline-accent has-[:focus-visible]:outline-2",
          compact ? "min-h-28 @min-[44rem]:min-h-40" : "min-h-40",
        )
        .onMount(followPointer().pipe(Mount.map(onPoint)))
        .children(
          h.svg
            .attr("aria-hidden", "true")
            .class("absolute inset-0 size-full overflow-visible")
            .children(
              series.some((item) => item.striped) &&
                h.defs.children(
                  h.pattern
                    .attrs({
                      id: "usage-stripes",
                      patternUnits: "userSpaceOnUse",
                      width: "4",
                      height: "4",
                      patternTransform: "rotate(45)",
                    })
                    .children(h.rect.attrs({ width: "2", height: "4" }).class("fill-ink-muted")),
                ),
              pointed !== null &&
                h.rect
                  .key("pointed")
                  .attrs({
                    x: percentage(pointed / count),
                    y: "0",
                    width: percentage(1 / count),
                    height: "100%",
                  })
                  .class("fill-fill-hover"),
              gridLine(h, "0%"),
              gridLine(h, "50%"),
              slots.map((item, index) => bar(h, { slot: item, series, index, count, top })),
              gridLine(h, "100%"),
            ),
          h.input
            .attrs({
              type: "range",
              min: "0",
              max: String(count - 1),
              step: "1",
              "aria-label": label,
              "aria-valuetext": valueText,
            })
            .value(String(pointed ?? count - 1))
            .on("focus", onPoint((count - 0.5) / count))
            .on("blur", onPoint(null))
            .on("input", ({ value }) => onPoint((Number(value) + 0.5) / count))
            .class("pointer-events-none absolute inset-0 size-full opacity-0"),
        ),
      timeAxis(h, { slots, labelsThatFit, onFit }),
    );
}

export function UsageChart<M>(
  h: Html.H<M>,
  options: {
    readonly simple: boolean;
    readonly period: UsagePeriod;
    readonly measure: UsageMeasure;
    readonly names: UsageNames;
    readonly colors: SeriesColors;
    readonly cursor: number | null;
    readonly labelsThatFit: number | null;
    readonly onPoint: (position: number | null) => M;
    readonly onFit: (count: number) => M;
  },
) {
  const { period, measure, names, colors, cursor, labelsThatFit, onPoint, onFit } = options;
  const { by } = period;
  const { step, series, slots } = chartUsage(period, { colors, measure });
  const count = slots.length;
  const pointed = cursor === null ? null : Math.min(count - 1, Math.floor(cursor * count));
  const slot = pointed === null ? undefined : slots[pointed];

  const described = slot ?? slots.at(-1);
  const costs = measure === "cost" ? breakdownCosts(period) : undefined;

  const describedValues =
    costs && described ? roundedCosts(described.values, described.total) : described?.values;

  const amounts =
    options.simple || slot
      ? (describedValues ?? [])
      : series.map(
          ({ ids }, index) =>
            costs?.get(ids[0] ?? null) ??
            slots.reduce(
              (sum, { values: { [index]: amount } }) => (amount ? addAmounts(sum, amount) : sum),
              { value: 0, unpriced: 0 },
            ),
        );

  const label = `${stepLabels[step]} ${measureLabels[measure].toLowerCase()}`;

  return h.figure
    .attr("aria-label", label)
    .class("flex min-w-0 flex-col gap-3", !options.simple && "min-h-84")
    .children(
      h.figcaption
        .class("flex min-h-6 flex-wrap items-baseline gap-x-2.5 text-[0.9375rem]")
        .children(
          h.span.class("font-semibold").children(label),
          h.span
            .class("text-[0.8125rem] text-ink-muted tabular-nums")
            .children(
              slot
                ? [
                    `${describeStart(slot.start)} · `,
                    AmountFigure(h, { measure, amount: slot.total, size: "whole" }),
                  ]
                : describeDays(period),
            ),
        ),
      UsagePlot(h, {
        measure,
        series,
        slots,
        pointed,
        label,
        labelsThatFit,
        onPoint,
        onFit,
        valueText:
          described &&
          [
            `${describeStart(described.start)}, ${amountText(measure, described.total)}${measure === "tokens" ? " tokens" : ""}`,
            ...(by === "day"
              ? []
              : series.flatMap((item, index) => {
                  const amount = describedValues?.[index];

                  return amount && amount.value + amount.unpriced > 0
                    ? [`${seriesName(item, { by, names })} ${amountText(measure, amount)}`]
                    : [];
                })),
          ].join(", "),
      }),
      by !== "day" &&
        !options.simple &&
        h.ul
          .attr(
            "aria-label",
            `${measureLabels[measure]}, ${slot ? describeStart(slot.start) : describeDays(period)}`,
          )
          .class(
            "grid grid-cols-[repeat(auto-fill,minmax(min(12rem,100%),1fr))] gap-x-6 gap-y-1 text-[0.8125rem]",
          )
          .children(
            series.map((item, index) =>
              h.li
                .key(item.color ?? "rest")
                .class(
                  "flex min-w-0 items-center gap-2 @max-[14rem]:grid @max-[14rem]:grid-cols-[auto_minmax(0,1fr)] @max-[14rem]:gap-y-0",
                )
                .children(
                  h.span
                    .attr("aria-hidden", "true")
                    .class("size-2.5 shrink-0 rounded-xs " + seriesPaint(item.color).swatch),
                  h.span
                    .class("truncate @max-[14rem]:whitespace-normal @max-[14rem]:wrap-anywhere")
                    .children(
                      choiceLabel(
                        h,
                        `legend-${index}`,
                        seriesName(item, { by, names }),
                        item.ids.length === 1
                          ? groupFilterPicture(by, item.ids[0] ?? null, names)
                          : undefined,
                      ),
                    ),
                  h.span
                    .class(
                      "ms-auto shrink-0 text-ink-muted tabular-nums @max-[14rem]:col-start-2 @max-[14rem]:ms-0",
                    )
                    .children(
                      amounts[index] && AmountFigure(h, { measure, amount: amounts[index] }),
                    ),
                ),
            ),
          ),
    );
}
