import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { currentFleet, fleetQuery } from "#/rpc/fleetQuery.ts";
import { loadedValue } from "#/rpc/keepLoaded.ts";
import { CurrentSession } from "#/rpc/SessionService.ts";
import { isAdmin } from "#/rpc/viewerRole.ts";
import { UsageMeasure } from "@fleetfrog/protocol/domain/preferences";
import { totalTokens } from "@fleetfrog/protocol/domain/usage";

import { AmountFigure } from "./AmountFigure.ts";
import { FigureNotes } from "./FigureNotes.ts";
import { ReadUsage } from "./readUsage.ts";
import { UsageChart } from "./UsageChart.ts";
import {
  agentName,
  amountText,
  percent,
  shareText,
  shortMoney,
  UsageAgentIcon,
  UsageNames,
} from "./usageLabels.ts";
import { amountOf, isSameScope, SeriesColors, UsagePeriod } from "./usageView.ts";

const Measured = { measure: UsageMeasure };
const Events = UiSchema.TaggedEnum({ Measured });

const Message = UiSchema.TaggedEnum({
  Measured,
  Pointed: { position: Schema.NullOr(Schema.Finite) },
  ToggledNotes: { open: Schema.Boolean },
});

export const UsagePanel = Html.component({
  name: "UsagePanel",
  props: Schema.Struct({
    owner: Schema.String,
    period: UsagePeriod,
    measure: UsageMeasure,
    names: UsageNames,
    colors: SeriesColors,
    outdated: Schema.Boolean,
  }),
  model: Schema.Struct({
    cursor: Schema.NullOr(Schema.Finite),
    notesOpen: Schema.Boolean,
  }),
  message: Message,
  events: Events,
  queries: {
    fleet: fleetQuery,
    session: { query: CurrentSession, args: () => ({}) },
    models: {
      query: ReadUsage,
      args: ({ props: { owner, period }, model: { notesOpen } }) =>
        notesOpen ? { owner, ...period.scope, by: "model" as const } : undefined,
    },
  },
}).make({
  init: () => ({ cursor: null, notesOpen: false }),
  onPropsChange: ({ period }, previous) =>
    isSameScope(period.scope, previous.period.scope)
      ? undefined
      : Message.Pointed({ position: null }),
  update: {
    Measured: ($, event) => $.emit(event),
    Pointed: ($, { position }) => $.evolve({ cursor: position }),
    ToggledNotes: ($, { open }) => $.evolve({ notesOpen: open }),
  },
  view: (h, { cursor, notesOpen }) => {
    const { period, measure, names, colors, outdated } = h.props;
    const { total, agents } = period;
    const all = amountOf(measure, total).value;

    return h.section
      .attr("aria-label", "Usage overview")
      .class("@container rounded-xl border border-line bg-surface p-4 text-sm sm:p-5")
      .children(
        h.div
          .class(
            "grid grid-cols-[minmax(0,1fr)] gap-x-7 gap-y-5 @min-[44rem]:grid-cols-[18rem_minmax(0,1fr)]",
          )
          .children(
            h.div
              .class(
                "flex flex-col gap-4 @min-[44rem]:border-e @min-[44rem]:border-line @min-[44rem]:pe-7",
              )
              .children(
                h.div.class("space-y-2").children(
                  h.div
                    .attrs({ role: "group", "aria-label": "Show in chart" })
                    .class("-mx-3 grid grid-cols-[minmax(0,1fr)] gap-1")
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
                            "flex items-baseline justify-between gap-2 @max-[14rem]:flex-wrap rounded-lg px-3 py-1.5 text-start enabled:hover:bg-fill-hover/60 aria-pressed:bg-fill-hover",
                          )
                          .children(
                            h.span
                              .class("text-[0.9375rem] font-semibold")
                              .children(option === "cost" ? "Estimated cost" : "Tokens"),
                            h.span
                              .class(
                                "text-2xl font-semibold tracking-tight tabular-nums @max-[14rem]:text-lg",
                              )
                              .children(
                                AmountFigure(h, {
                                  measure: option,
                                  amount: amountOf(option, total),
                                }),
                              ),
                          ),
                      ),
                    ),
                  FigureNotes(h, {
                    period,
                    outdated,
                    models: loadedValue(h.queries.models)?.groups ?? [],
                    prices: currentFleet(h.queries.fleet)?.prices ?? [],
                    admin: isAdmin(h.queries.session),
                    open: notesOpen,
                    onOpenChange: (open) => Message.ToggledNotes({ open }),
                  }),
                ),
                h.ul.class("grid grid-cols-[minmax(0,1fr)] gap-1").children(
                  agents.map((agent) =>
                    h.li
                      .key(agent.id ?? "")
                      .class(
                        "grid min-h-7 grid-cols-[minmax(0,1fr)_auto_3.5rem] items-center gap-2 @max-[14rem]:flex @max-[14rem]:flex-wrap @max-[14rem]:justify-between",
                      )
                      .children(
                        h.span
                          .class("flex items-center gap-2 font-medium @max-[14rem]:w-full")
                          .children(
                            UsageAgentIcon(h, agent.id, "size-4 shrink-0"),
                            h.span
                              .attr("title", agentName(agent.id))
                              .class("min-w-0 truncate")
                              .children(agentName(agent.id)),
                          ),
                        h.span
                          .class("font-semibold tabular-nums")
                          .children(AmountFigure(h, { measure, amount: amountOf(measure, agent) })),
                        h.span
                          .class("text-end text-[0.8125rem] text-ink-muted tabular-nums")
                          .children(shareText(amountOf(measure, agent), all)),
                      ),
                  ),
                ),
                h.p
                  .class(
                    "flex justify-between gap-2 border-t border-line pt-3 text-[0.8125rem] text-ink-muted @max-[14rem]:flex-wrap",
                  )
                  .children(
                    measure === "cost" ? "Saved by caching" : "Read from cache",
                    h.span
                      .class("font-semibold whitespace-nowrap text-ink tabular-nums")
                      .children(
                        measure === "cost"
                          ? shortMoney(total.cacheSaving ?? 0)
                          : percent.format(total.cacheRead / totalTokens(total)),
                      ),
                  ),
              ),
            UsageChart(h, {
              period,
              measure,
              names,
              colors,
              cursor,
              onPoint: (position) => Message.Pointed({ position }),
            }),
          ),
      );
  },
});
