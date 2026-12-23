import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component } from "effect/ui";
import { Html } from "effect/ui/html";

import { currentFleet, fleetQuery } from "#/rpc/fleetQuery.ts";
import { loadedValue } from "#/rpc/keepLoaded.ts";
import { AgentIcon } from "#/ui/AgentIcon.ts";
import { formatRelative } from "#/ui/formatRelativeTime.ts";
import { pageLoadingMark } from "#/ui/Loading.ts";
import { Now } from "#/ui/RelativeTime.ts";
import { creditsAndResetsAt } from "@fleetfrog/protocol/domain/limits";

import { Gauge } from "../fleet/Gauge.ts";
import { LiveProjects } from "../projects/projectCommands.ts";
import {
  describeAvailableResets,
  describeBalance,
  describeReset,
  describeSpending,
  describeWindow,
  tellApart,
} from "./limitsView.ts";
import { ReadLimits } from "./readLimits.ts";
import { agentName, groupName, wholeNumber } from "./usageLabels.ts";

import type {
  LimitCredits,
  LimitReset,
  LimitSpending,
  LimitWindow,
} from "@fleetfrog/protocol/domain/limits";

const nearlyUsed = 90;

const wholePercent = new Intl.NumberFormat(undefined, {
  style: "percent",
  maximumFractionDigits: 0,
});

function FactHeading<M>(h: Html.H<M>, label: string, value: string | null) {
  return h.div
    .class("flex items-baseline justify-between gap-x-2")
    .children(
      h.span.class("min-w-0 font-medium wrap-anywhere").children(label),
      value !== null &&
        h.span.class("shrink-0 font-semibold whitespace-nowrap tabular-nums").children(value),
    );
}

const factNote = "text-[0.8125rem] text-ink-muted";

function WindowFact<M>(h: Html.H<M>, window: LimitWindow, now: number) {
  const { over, text } = describeReset(window, now);

  return h.li.class("min-w-0 space-y-1").children(
    FactHeading(
      h,
      describeWindow(window),
      over ? null : `${wholePercent.format(window.usedPercent / 100)} used`,
    ),
    Gauge(h, {
      share: over ? 0 : Math.min(1, window.usedPercent / 100),
      problem: window.usedPercent >= nearlyUsed,
      ticks: false,
    }),
    h.p.class(factNote).children(text),
  );
}

function CreditsFact<M>(h: Html.H<M>, credits: LimitCredits) {
  return h.li
    .class("min-w-0")
    .children(
      FactHeading(h, "Credits", describeBalance(credits)),
      credits.paying && h.p.class("text-[0.8125rem]").children("Plan limit reached, using credits"),
    );
}

function SpendingFact<M>(h: Html.H<M>, spending: LimitSpending) {
  const { spent, note } = describeSpending(spending);

  return h.li
    .class("min-w-0")
    .children(FactHeading(h, "Spent", spent), h.p.class(factNote).children(note));
}

function ResetsFact<M>(h: Html.H<M>, resets: readonly LimitReset[], now: number) {
  const { available, detailed, undetailed } = describeAvailableResets(resets, now);

  return h.li.class("min-w-0").children(
    FactHeading(h, "Resets", `${wholeNumber.format(available)} available`),
    h.ul.class(factNote + " wrap-anywhere").children(
      detailed.map(({ name, expiry }, index) =>
        h.li
          .key(String(index))
          .children(
            name,
            expiry && ", expires ",
            expiry &&
              h.span.class(expiry.soon ? "font-semibold text-ink" : "").children(expiry.text),
          ),
      ),
      detailed.length > 0 &&
        undetailed > 0 &&
        h.li.key("undetailed").children(`${wholeNumber.format(undetailed)} more without details`),
    ),
  );
}

export const LimitsStrip = Html.component({
  name: "LimitsStrip",
  props: Schema.Struct({ owner: Schema.String, holdsPage: Schema.Boolean }),
  model: Schema.Null,
  message: Schema.Never,
  queries: {
    fleet: fleetQuery,
    now: { query: Now, args: () => ({}) },
    limits: { query: ReadLimits, args: ({ props: { owner } }) => ({ owner }) },
    projects: { query: LiveProjects, args: ({ props: { owner } }) => ({ owner }) },
  },
})
  .make({
    init: () => null,
    update: () => null,
    view: (h) => {
      const { now, projects, fleet } = h.queries;
      const limits = loadedValue(h.queries.limits);

      if (
        h.props.holdsPage &&
        (AsyncResult.isInitial(h.queries.limits) || AsyncResult.isInitial(now))
      ) {
        return pageLoadingMark(h);
      }

      if (!limits?.length || !AsyncResult.isSuccess(now)) {
        return h.text("");
      }

      const names = {
        snapshot: AsyncResult.isSuccess(projects) ? projects.value : null,
        fleet: currentFleet(fleet),
      };

      return h.section
        .attr("aria-label", "Subscription limits")
        .class("rounded-xl border border-line bg-surface px-4 sm:px-5")
        .children(
          h.ul.class("divide-y divide-line").children(
            limits.map((account) => {
              const { tool, plan, windows, readAt, homes, payAsYouGo } = account;
              const [{ machine, home }] = homes;

              const place = tellApart(account, limits, (id) => groupName("machine", id, names));

              const details = [plan, place].filter((detail) => detail !== null);
              const { credits, resets = [] } = creditsAndResetsAt(account, now.value);

              return h.li
                .key(JSON.stringify([tool, machine, home]))
                .class(
                  "grid grid-cols-[minmax(0,1fr)_7rem] gap-x-6 gap-y-2 py-2.5 lg:grid-cols-[12rem_minmax(0,1fr)_7rem]",
                )
                .children(
                  h.div
                    .class("flex min-w-0 items-start gap-2.5")
                    .children(
                      AgentIcon(h, tool, "mt-0.5"),
                      h.div
                        .class("min-w-0")
                        .children(
                          h.h2.class("font-semibold").children(agentName(tool)),
                          h.p
                            .class("text-[0.8125rem] wrap-anywhere text-ink-muted empty:hidden")
                            .children(details.join(" · ")),
                        ),
                    ),
                  h.p
                    .class(
                      "text-end text-[0.8125rem] leading-5 text-ink-muted tabular-nums lg:col-start-3 lg:row-start-1",
                    )
                    .children(
                      h.span.class("block").children("Checked "),
                      formatRelative(readAt, now.value),
                    ),
                  h.ul
                    .class(
                      "col-span-2 grid min-w-0 grid-cols-[minmax(0,1fr)] gap-x-4 gap-y-2 min-[24rem]:grid-cols-2 sm:gap-x-6 md:grid-cols-3 lg:col-span-1 lg:col-start-2 lg:row-start-1 xl:grid-cols-4",
                    )
                    .children(
                      windows.map((window, index) =>
                        WindowFact(h, window, now.value).key(String(index)),
                      ),
                      credits && CreditsFact(h, credits).key("credits"),
                      payAsYouGo && SpendingFact(h, payAsYouGo).key("spending"),
                      resets.length > 0 && ResetsFact(h, resets, now.value).key("resets"),
                    ),
                );
            }),
          ),
        );
    },
  })
  .pipe(Component.provide(Now.layer));
