import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { AppRoute } from "#/app/routes.ts";
import { forwardLink } from "#/ui/forwardLink.ts";
import { ProjectId } from "@fleetfrog/protocol/domain/history";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { totalTokens } from "@fleetfrog/protocol/domain/usage";

import { ReadUsage } from "./readUsage.ts";
import { recentUsage } from "./recentCosts.ts";
import { UsageChart } from "./UsageChart.ts";
import { amountText, countingText, describeUnpriced, wholeNumber } from "./usageLabels.ts";
import { amountOf, assignColors, UsagePeriod } from "./usageView.ts";

const Message = UiSchema.TaggedEnum({
  Pointed: { position: Schema.NullOr(Schema.Number) },
  Received: { period: UsagePeriod },
});

function chartedMeasure({ total }: UsagePeriod) {
  return total.cost === null ? "tokens" : "cost";
}

export const UsageSummary = Html.component({
  name: "UsageSummary",
  props: Schema.Struct({
    owner: Schema.String,
    of: Schema.Union([
      Schema.Struct({ project: ProjectId }),
      Schema.Struct({ machine: MachineId }),
    ]),
    titleClass: Schema.String,
  }),
  model: Schema.Struct({
    cursor: Schema.NullOr(Schema.Number),
    colors: Schema.Array(Schema.String),
  }),
  message: Message,
  restore: false,
  queries: {
    usage: {
      query: ReadUsage,
      args: ({ props: { owner, of } }) => recentUsage(owner, "model", of),
      onChange: (result) =>
        AsyncResult.isSuccess(result) ? Message.Received({ period: result.value }) : undefined,
    },
  },
})
  .make({
    init: () => ({ cursor: null, colors: [] }),
    update: {
      Pointed: ($, { position }) => $.evolve({ cursor: position }),
      Received: ($, { period }) =>
        $.evolve({ colors: assignColors($.model.colors, period, chartedMeasure(period)) }),
    },
    view: (h, { cursor, colors }) => {
      const { of, titleClass } = h.props;
      const { usage } = h.queries;
      const failed = AsyncResult.isFailure(usage);
      const period = AsyncResult.getOrElse(usage, () => null);

      if (period === null) {
        return failed
          ? h.p
              .attr("role", "status")
              .class("text-sm text-ink-muted")
              .children("Unable to load usage. FleetFrog will try again within a minute.")
          : h.text("");
      }

      const { total, uncounted } = period;

      const counted = totalTokens(total) > 0;

      if (!counted && uncounted === 0) {
        return h.text("");
      }

      const measure = chartedMeasure(period);

      const figures = [
        ["Estimated cost", amountText("cost", amountOf("cost", total), "compact")],
        ["Tokens", amountText("tokens", amountOf("tokens", total), "compact")],
        ["Sessions", wholeNumber.format(total.sessions)],
      ] as const;

      return h.section.class("space-y-2").children(
        h.div
          .class("flex min-h-9 items-center text-sm")
          .children(
            h.h3.class(titleClass).children("Usage"),
            forwardLink(h, AppRoute.Usage.href({ search: { ...of, by: "model" } }), "Open Usage"),
          ),
        !counted &&
          h.p
            .attr("role", "status")
            .class("text-sm text-ink-muted")
            .children(countingText(uncounted)),
        counted &&
          h.div
            .class("@container rounded-xl border border-line bg-surface p-4 text-sm sm:p-5")
            .children(
              h.div
                .class("grid gap-x-7 gap-y-5 @min-[44rem]:grid-cols-[14rem_minmax(0,1fr)]")
                .children(
                  h.div
                    .class("flex flex-col justify-center gap-3")
                    .children(
                      h.dl
                        .class("space-y-1.5")
                        .children(
                          figures.map(([term, value]) =>
                            h.div
                              .key(term)
                              .class("flex items-baseline justify-between gap-3")
                              .children(
                                h.dt.class("text-ink-muted").children(term),
                                h.dd.class("text-lg font-semibold tabular-nums").children(value),
                              ),
                          ),
                        ),
                      h.p
                        .class("text-[0.8125rem] text-ink-muted")
                        .children(
                          "Cost is in US dollars at API list prices.",
                          total.unpriced > 0 && ` ${describeUnpriced(total.unpriced)}`,
                          failed
                            ? " Unable to load the latest usage. FleetFrog will try again within a minute."
                            : uncounted > 0 && ` ${countingText(uncounted)}`,
                        ),
                    ),
                  UsageChart(h, {
                    period,
                    measure,
                    names: { snapshot: null, fleet: null },
                    colors: assignColors(colors, period, measure),
                    cursor,
                    onPoint: (position) => Message.Pointed({ position }),
                  }),
                ),
            ),
      );
    },
  })
  .pipe(Component.provide(ReadUsage.layer));
