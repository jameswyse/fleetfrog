import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { ChevronRight } from "lucide";

import { Icon } from "#/ui/Icon.ts";
import { rowHighlight } from "#/ui/rowHighlight.ts";
import { seriesPaint } from "#/ui/seriesColors.ts";
import { ActionsUsage, type RunnerUsage } from "@fleetfrog/protocol/domain/actionsUsage";

import { UsagePlot } from "./UsageChart.ts";
import { describeDates, describeStart, money } from "./usageLabels.ts";

const Message = UiSchema.TaggedEnum({
  Pointed: { position: Schema.NullOr(Schema.Finite) },
  Fitted: { count: Schema.Finite },
});

const number = new Intl.NumberFormat();
const minutes = (value: number) => `${number.format(value)} min`;
const amount = (value: number) => ({ value, unpriced: 0 });

const series = [
  { color: "chart-1", ids: ["net"] },
  { color: null, ids: ["discount"], striped: true },
] as const;

const row =
  "grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 px-4 py-3 tabular-nums @min-[44rem]:grid-cols-[minmax(0,1.6fr)_repeat(4,minmax(0,1fr))] @min-[44rem]:px-5";

const detail = "text-end text-ink-muted @max-[44rem]:hidden";

function amounts<M>(h: Html.H<M>, usage: Omit<RunnerUsage, "sku">, level: "repo" | "runner") {
  const { grossAmount, netAmount, discountAmount } = usage;

  const price = (label: string, value: number, style: string) =>
    h.span
      .attr("data-personal", "")
      .class(style)
      .children(h.span.class("sr-only").children(label + " "), money(value));

  return [
    h.span.class(detail).children(minutes(usage.minutes)),
    price("Before discounts", grossAmount, detail),
    price("Discounts", discountAmount, detail),
    price("Cost", netAmount, "text-end font-semibold"),
    h.span
      .attr("data-personal", "")
      .class(
        "col-span-full flex flex-wrap gap-x-3 ps-6 text-[0.8125rem] font-normal text-ink-muted @min-[44rem]:hidden",
        level === "repo" && "group-not-open/repo:hidden",
      )
      .children(
        level === "repo" && h.span.children(minutes(usage.minutes)),
        h.span.children(`Before discounts ${money(grossAmount)}`),
        h.span.children(`Discounts ${money(discountAmount)}`),
      ),
  ];
}

function runner<M>(h: Html.H<M>, usage: RunnerUsage) {
  return h.div
    .key(usage.sku)
    .class(row, "bg-fill-hover/40 text-[0.8125rem]")
    .children(
      h.span
        .class("flex flex-wrap items-baseline gap-x-2 ps-6 wrap-anywhere")
        .children(
          h.span.class("font-medium").children(usage.sku.replace(/^Actions /i, "")),
          h.span.class("text-ink-muted @min-[44rem]:hidden").children(minutes(usage.minutes)),
        ),
      amounts(h, usage, "runner"),
    );
}

function repositories<M>(h: Html.H<M>, report: ActionsUsage) {
  return h.section
    .attr("aria-label", "Actions by repo")
    .class("@container overflow-hidden rounded-xl border border-line bg-surface")
    .children(
      h.div
        .class(row, "border-b border-line text-[0.8125rem] font-medium text-ink-muted")
        .children(
          h.h2.class("text-sm font-semibold text-ink").children("Repo"),
          h.span.class(detail).children("Minutes"),
          h.span.class(detail).children("Before discounts"),
          h.span.class(detail).children("Discounts"),
          h.span.class("text-end").children("Cost"),
        ),
      report.repositories.map((repo) =>
        h.details
          .key(repo.repository)
          .class("group/repo")
          .children(
            h.summary
              .class(
                row,
                "cursor-pointer list-none font-medium focus-visible:-outline-offset-2 [&::-webkit-details-marker]:hidden",
                rowHighlight,
              )
              .children(
                h.span
                  .class("flex items-center gap-2 wrap-anywhere")
                  .children(
                    Icon(
                      h,
                      ChevronRight,
                      "size-4 shrink-0 text-ink-muted group-open/repo:rotate-90",
                    ),
                    h.span.attr("data-personal", "").children(repo.repository),
                  ),
                amounts(h, repo, "repo"),
              ),
            repo.runners.map((item) => runner(h, item)),
          ),
      ),
    );
}

export const ActionsPanel = Html.component({
  name: "ActionsPanel",
  props: Schema.Struct({ report: ActionsUsage }),
  model: Schema.Struct({
    cursor: Schema.NullOr(Schema.Finite),
    labelsThatFit: Schema.NullOr(Schema.Finite),
  }),
  message: Message,
}).make({
  init: () => ({ cursor: null, labelsThatFit: null }),
  update: {
    Pointed: ($, { position }) => $.evolve({ cursor: position }),
    Fitted: ($, { count }) => $.evolve({ labelsThatFit: count }),
  },
  view: (h, { cursor, labelsThatFit }) => {
    const { report } = h.props;
    const { days, partial } = report;

    const pointed =
      cursor === null ? null : Math.min(days.length - 1, Math.floor(cursor * days.length));

    const current = pointed === null ? undefined : days[pointed];
    const selected = current ?? days.at(-1);

    const slots = days.map(({ day, grossAmount, netAmount, discountAmount }) => ({
      start: day,
      total: amount(grossAmount),
      values: [amount(netAmount), amount(discountAmount)],
    }));

    const panel = h.div
      .class("space-y-4")
      .children(
        partial &&
          h.p
            .attr("role", "status")
            .class("text-ink-muted")
            .children("Some figures may be missing or out of date."),
      );

    if (!report.repositories.length) {
      return panel.children(
        h.p
          .class("py-12 text-center text-ink-muted")
          .children(
            partial
              ? "No runner minutes reported. Try another period."
              : "No runner minutes in this period.",
          ),
      );
    }

    return panel.children(
      h.section
        .attr("aria-label", "GitHub Actions runners")
        .class("@container rounded-xl border border-line bg-surface p-4 sm:p-5")
        .children(
          h.div
            .class(
              "grid min-w-0 grid-cols-[minmax(0,1fr)] gap-5 @min-[44rem]:grid-cols-[17rem_minmax(0,1fr)]",
            )
            .children(
              h.div
                .class(
                  "space-y-3 tabular-nums @max-[44rem]:space-y-1 @min-[44rem]:border-e @min-[44rem]:border-line @min-[44rem]:pe-5",
                )
                .children(
                  h.h2
                    .class("text-[0.9375rem] font-semibold @max-[44rem]:sr-only")
                    .children("Cost"),
                  h.div
                    .class("flex flex-wrap items-baseline justify-between gap-x-3")
                    .children(
                      h.strong
                        .attr("data-personal", "")
                        .class("text-2xl font-semibold tracking-tight")
                        .children(money(report.netAmount)),
                      h.span.class("text-ink-muted").children(minutes(report.minutes)),
                    ),
                  h.p
                    .attr("data-personal", "")
                    .class("text-[0.8125rem] text-ink-muted @min-[44rem]:hidden")
                    .children(`${money(report.grossAmount)} before discounts`),
                  h.dl
                    .class(
                      "space-y-2 border-t border-line pt-3 text-[0.8125rem] @max-[44rem]:hidden",
                    )
                    .children(
                      (
                        [
                          ["Before discounts", money(report.grossAmount)],
                          ["Discounts", money(report.discountAmount)],
                        ] as const
                      ).map(([label, value]) =>
                        h.div
                          .key(label)
                          .class("flex flex-wrap justify-between gap-x-2")
                          .children(
                            h.dt.class("text-ink-muted").children(label),
                            h.dd.attr("data-personal", "").class("font-medium").children(value),
                          ),
                      ),
                    ),
                ),
              h.figure
                .attr("data-personal", "")
                .class("flex min-w-0 flex-col gap-3 @max-[44rem]:gap-2")
                .children(
                  h.figcaption
                    .class("flex flex-wrap items-baseline gap-x-2 tabular-nums")
                    .children(
                      h.span.class("font-semibold").children("Daily cost"),
                      h.span
                        .class("text-[0.8125rem] text-ink-muted")
                        .children(
                          current
                            ? `${describeStart(current.day)} UTC · ${minutes(current.minutes)}`
                            : `${describeDates(report)} UTC`,
                        ),
                    ),
                  UsagePlot(h, {
                    measure: "cost",
                    series,
                    slots,
                    pointed,
                    labelsThatFit,
                    compact: true,
                    label: "Daily runner cost",
                    valueText:
                      selected &&
                      `${describeStart(selected.day)} UTC, Cost ${money(selected.netAmount)}, Discounts ${money(selected.discountAmount)}, ${minutes(selected.minutes)}`,
                    onPoint: (position) => Message.Pointed({ position }),
                    onFit: (count) => Message.Fitted({ count }),
                  }),
                  h.div.class("flex flex-wrap gap-x-5 text-[0.8125rem] tabular-nums").children(
                    series.map(({ color }, index) =>
                      h.span
                        .key(String(index))
                        .class("flex flex-wrap items-center gap-x-1.5")
                        .children(
                          h.span.class(
                            "size-3 rounded-xs",
                            color === null
                              ? "bg-[repeating-linear-gradient(135deg,var(--ink-muted)_0_2px,transparent_2px_4px)]"
                              : seriesPaint(color).swatch,
                          ),
                          index === 0 ? "Cost" : "Discounts",
                          (current || index === 1) &&
                            h.span
                              .class("font-semibold", !current && "@min-[44rem]:hidden")
                              .children(
                                money(
                                  index === 0
                                    ? (current ?? report).netAmount
                                    : (current ?? report).discountAmount,
                                ),
                              ),
                        ),
                    ),
                  ),
                ),
            ),
        ),
      repositories(h, report),
    );
  },
});
