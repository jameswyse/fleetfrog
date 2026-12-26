import { TriangleAlert } from "lucide";

import { Icon } from "#/ui/Icon.ts";
import { seriesPaint, totalColor } from "#/ui/seriesColors.ts";

import { overviewCell } from "../overview/OverviewTable.ts";
import { AmountFigure } from "./AmountFigure.ts";
import { countingText, describeUnpriced } from "./usageLabels.ts";

import type { Html } from "effect/ui/html";

import type { RecentCosts } from "./recentCosts.ts";

const barWidth = 0.7;
const shortestBar = 0.05;

function dailyBars<M>(
  h: Html.H<M>,
  {
    days,
    busiestDay,
    className,
  }: { days: ReadonlyArray<number>; busiestDay: number } & {
    className: string;
  },
) {
  return h.svg
    .attrs({
      viewBox: `0 0 ${days.length} 1`,
      preserveAspectRatio: "none",
      "aria-hidden": "true",
    })
    .class("border-b border-line " + className)
    .children(
      days.map((cost, index) => {
        const height = Math.max(shortestBar, cost / busiestDay);

        return (
          cost > 0 &&
          h.rect
            .key(String(index))
            .attrs({
              x: String(index + (1 - barWidth) / 2),
              y: (1 - height).toFixed(3),
              width: String(barWidth),
              height: height.toFixed(3),
            })
            .class(seriesPaint(totalColor).fill)
        );
      }),
    );
}

export function CostCell<M>(
  h: Html.H<M>,
  {
    costs,
    id,
    compact,
  }: { readonly costs: RecentCosts | null; readonly id: string; readonly compact: boolean },
) {
  const label = h.span.class("text-ink-muted @machines:sr-only").children("Cost ");

  if (costs?._tag === "Unavailable") {
    return h.span
      .key("cost")
      .class(overviewCell + "col-span-6 max-xs:min-h-11 text-ink-muted")
      .children(
        label,
        h.span
          .class("@machines:inline-block @machines:first-letter:uppercase")
          .children("unavailable"),
      );
  }

  if (costs === null) {
    return h.span
      .key("cost")
      .class(overviewCell + "col-span-6 invisible max-xs:min-h-11")
      .children(label, "–");
  }

  const cost = costs.groups.get(id);
  const unpriced = cost?.amount.unpriced ?? 0;

  const doubts =
    [
      unpriced > 0 && describeUnpriced(unpriced),
      costs.uncounted > 0 && countingText(costs.uncounted),
      costs.outdated && "Couldn’t refresh costs. This may be out of date.",
    ]
      .filter((doubt) => doubt !== false)
      .join(" ") || undefined;

  const warning = [
    costs.outdated && Icon(h, TriangleAlert, "ms-1.5 inline size-3.5 text-changes"),
    doubts && h.span.class("sr-only").children(` ${doubts}`),
  ];

  if (cost === undefined) {
    return h.span
      .key("cost")
      .attr("title", doubts)
      .class(overviewCell + "col-span-6 max-xs:min-h-11 text-ink-muted")
      .children(
        label,
        h.span.attr("aria-hidden", "true").children("–"),
        h.span.class("sr-only").children("No usage counted in the last 30 days."),
        warning,
      );
  }

  return h.span
    .key("cost")
    .class(
      overviewCell +
        "col-span-6 flex items-center gap-3 max-xs:flex-col max-xs:items-stretch max-xs:gap-1 @machines:flex-col @machines:items-stretch " +
        (compact
          ? "@machines:gap-0.5 @min-[80rem]:flex-row @min-[80rem]:items-center @min-[80rem]:gap-3"
          : "@machines:gap-1"),
    )
    .children(
      h.span
        .attr("title", doubts)
        .class("min-w-28 shrink-0 whitespace-nowrap @machines:min-w-20 @machines:leading-tight")
        .children(
          label,
          h.span
            .class("font-semibold tabular-nums @machines:text-[0.9375rem] @machines:leading-tight")
            .children(AmountFigure(h, { measure: "cost", amount: cost.amount })),
          warning,
        ),
      dailyBars(h, {
        days: cost.days,
        busiestDay: costs.busiestDay,
        className:
          "h-5 min-w-0 flex-1 max-xs:w-full max-xs:flex-none @machines:w-full @machines:flex-none " +
          (compact
            ? "@machines:h-2.5 @min-[80rem]:h-5 @min-[80rem]:w-auto @min-[80rem]:flex-1"
            : ""),
      }),
    );
}
