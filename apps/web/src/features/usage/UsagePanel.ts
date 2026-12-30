import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { UsageMeasure } from "@fleetfrog/protocol/domain/preferences";

import { AmountFigure } from "./AmountFigure.ts";
import { UsageChart } from "./UsageChart.ts";
import {
  agentName,
  amountText,
  isMinimum,
  columnLabels,
  notReported,
  percent,
  shareText,
  shortMoney,
  UsageAgentIcon,
  UsageNames,
} from "./usageLabels.ts";
import {
  isBreakdown,
  amountOf,
  isSameScope,
  largestFirst,
  SeriesColors,
  UsagePeriod,
} from "./usageView.ts";

import type { View } from "effect/ui";

const Measured = { measure: UsageMeasure };
const Events = UiSchema.TaggedEnum({ Measured });

const Message = UiSchema.TaggedEnum({
  Measured,
  Pointed: { position: Schema.NullOr(Schema.Finite) },
  FittedLabels: { count: Schema.Finite },
});

export const UsagePanel = Html.component({
  name: "UsagePanel",
  props: Schema.Struct({
    simple: Schema.Boolean,
    period: UsagePeriod,
    measure: UsageMeasure,
    names: UsageNames,
    colors: SeriesColors,
  }),
  model: Schema.Struct({
    cursor: Schema.NullOr(Schema.Finite),
    labelsThatFit: Schema.NullOr(Schema.Finite),
  }),
  message: Message,
  events: Events,
}).make({
  init: () => ({ cursor: null, labelsThatFit: null }),
  onPropsChange: ({ period }, previous) =>
    isSameScope(period.scope, previous.period.scope)
      ? undefined
      : Message.Pointed({ position: null }),
  update: {
    Measured: ($, event) => $.emit(event),
    Pointed: ($, { position }) => $.evolve({ cursor: position }),
    FittedLabels: ($, { count }) => $.evolve({ labelsThatFit: count }),
  },
  view: (h, { cursor, labelsThatFit }) => {
    const { period, measure, names, colors } = h.props;
    const { total, agents } = period;

    const fast =
      period.by === "speed" && measure === "cost"
        ? period.groups.find(({ id }) => id === "fast")
        : undefined;

    const all = amountOf(measure, total).value;

    const detail = (label: string, figure: View.Input<typeof Message.Type>) =>
      h.div
        .class("flex justify-between gap-2 @max-[14rem]:flex-wrap")
        .children(
          h.dt.children(label),
          h.dd.class("font-semibold whitespace-nowrap text-ink tabular-nums").children(figure),
        );

    return h.section
      .attr("aria-label", "Usage overview")
      .class("@container rounded-xl border border-line bg-surface p-4 text-sm sm:p-5")
      .children(
        h.div
          .class(
            "grid grid-cols-[minmax(0,1fr)] gap-5 @min-[44rem]:grid-cols-[20rem_minmax(0,1fr)]",
          )
          .children(
            h.div
              .class(
                "flex flex-col gap-4 @min-[44rem]:border-e @min-[44rem]:border-line @min-[44rem]:pe-5",
              )
              .children(
                h.div
                  .attrs({ role: "group", "aria-label": "Show in chart" })
                  .class(
                    "grid grid-cols-[minmax(0,1fr)] gap-1 max-md:@min-[19rem]:grid-cols-[1.35fr_1fr]",
                  )
                  .children(
                    UsageMeasure.literals.map((option) =>
                      h.button
                        .key(option)
                        .attrs({
                          type: "button",
                          "aria-pressed": option === measure ? "true" : "false",
                          title: amountText(option, amountOf(option, total)),
                        })
                        .disabled(option === "cost" && total.cost === null)
                        .on("click", Message.Measured({ measure: option }))
                        .class(
                          "max-md:min-h-11 max-md:@min-[19rem]:flex-col max-md:@min-[19rem]:items-start max-md:@min-[19rem]:gap-0.5 max-md:@min-[19rem]:py-2 flex items-center justify-between gap-2 @max-[14rem]:flex-wrap rounded-lg ps-3 py-1.5 text-start enabled:hover:bg-fill-hover/60 aria-pressed:bg-fill-hover " +
                            (isMinimum(amountOf("cost", total)) ? "pe-5" : "pe-3"),
                        )
                        .children(
                          h.span
                            .class("text-[0.9375rem] font-semibold")
                            .children(option === "cost" ? "Estimated API cost" : "Tokens"),
                          h.span
                            .class(
                              "ms-auto max-md:@min-[19rem]:ms-0 text-2xl font-semibold tracking-tight tabular-nums @max-[14rem]:text-lg",
                            )
                            .children(
                              AmountFigure(h, {
                                measure: option,
                                amount: amountOf(option, total),
                                size:
                                  option === "cost" && isBreakdown(period.by) ? "whole" : "compact",
                              }),
                            ),
                        ),
                    ),
                  ),
                !h.props.simple &&
                  h.ul.class("grid grid-cols-[minmax(0,1fr)] gap-1 px-3").children(
                    largestFirst(agents, measure).map((agent) =>
                      h.li
                        .key(agent.id ?? "")
                        .class(
                          "grid grid-cols-[minmax(0,1fr)_auto_3rem] items-baseline gap-2 leading-7 @max-[14rem]:flex @max-[14rem]:flex-wrap @max-[14rem]:justify-between",
                        )
                        .children(
                          h.span
                            .class("flex items-baseline gap-2 font-medium @max-[14rem]:w-full")
                            .children(
                              UsageAgentIcon(h, agent.id, "size-4 shrink-0 self-center"),
                              h.span
                                .attr("title", agentName(agent.id))
                                .class("min-w-0 truncate")
                                .children(agentName(agent.id)),
                            ),
                          h.span
                            .class("font-semibold tabular-nums")
                            .children(
                              AmountFigure(h, { measure, amount: amountOf(measure, agent) }),
                            ),
                          h.span
                            .class("text-end text-[0.8125rem] text-ink-muted tabular-nums")
                            .children(shareText(amountOf(measure, agent), all)),
                        ),
                    ),
                  ),
                h.dl
                  .class(
                    "grid gap-2 border-t border-line px-3 pt-3 text-[0.8125rem] text-ink-muted",
                  )
                  .children(
                    detail(
                      columnLabels.cacheHitRate,
                      total.cacheHitRate === null
                        ? notReported(h)
                        : percent.format(total.cacheHitRate),
                    ),
                    fast
                      ? detail(
                          "Extra for fast",
                          AmountFigure(h, {
                            measure,
                            amount: { value: fast.extraForFast ?? 0, unpriced: fast.unpriced },
                          }),
                        )
                      : !h.props.simple &&
                          measure === "cost" &&
                          detail("Saved by caching", shortMoney(total.cacheSaving ?? 0)),
                  ),
              ),
            UsageChart(h, {
              simple: h.props.simple,
              period,
              measure,
              names,
              colors,
              cursor,
              labelsThatFit,
              onPoint: (position) => Message.Pointed({ position }),
              onFit: (count) => Message.FittedLabels({ count }),
            }),
          ),
      );
  },
});
