import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component } from "effect/ui";
import { Html } from "effect/ui/html";

import { currentFleet, fleetQuery } from "#/rpc/fleetQuery.ts";
import { loadedValue } from "#/rpc/keepLoaded.ts";
import { AgentIcon } from "#/ui/AgentIcon.ts";
import { formatRelative } from "#/ui/formatRelativeTime.ts";
import { Now } from "#/ui/RelativeTime.ts";
import { creditsAndResetsAt } from "@fleetfrog/protocol/domain/limits";

import { Gauge } from "../fleet/Gauge.ts";
import { LiveProjects } from "../projects/projectCommands.ts";
import {
  describeBalance,
  describeReset,
  describeResets,
  describeWindow,
  tellApart,
} from "./limitsView.ts";
import { ReadLimits } from "./readLimits.ts";
import { agentName, groupName } from "./usageLabels.ts";

import type { LimitCredits, LimitReset, LimitWindow } from "@fleetfrog/protocol/domain/limits";

const nearlyUsed = 90;

const wholePercent = new Intl.NumberFormat(undefined, {
  style: "percent",
  maximumFractionDigits: 0,
});

const wholeNumber = new Intl.NumberFormat();

function FactHeading<M>(
  h: Html.H<M>,
  {
    label,
    detail,
    value,
  }: { readonly label: string; readonly detail?: string | null; readonly value: string | null },
) {
  return h.div
    .class("flex flex-wrap items-baseline gap-x-2")
    .children(
      h.span.class("font-medium").children(label),
      h.span.class("grow text-[0.8125rem] text-ink-muted").children(detail),
      value !== null &&
        h.span.class("ms-auto font-semibold whitespace-nowrap tabular-nums").children(value),
    );
}

const factNote = "text-[0.8125rem] wrap-anywhere text-ink-muted";

function WindowFact<M>(h: Html.H<M>, window: LimitWindow, now: number) {
  const { over, text } = describeReset(window, now);

  return h.li.class("min-w-0 space-y-1.5").children(
    FactHeading(h, {
      label: describeWindow(window),
      detail: text,
      value: over ? null : `${wholePercent.format(window.usedPercent / 100)} used`,
    }),
    Gauge(h, {
      share: over ? 0 : Math.min(1, window.usedPercent / 100),
      problem: window.usedPercent >= nearlyUsed,
      ticks: false,
    }),
  );
}

function CreditsFact<M>(h: Html.H<M>, credits: LimitCredits) {
  return h.li
    .class("min-w-0")
    .children(
      FactHeading(h, { label: "Credits", value: describeBalance(credits) }),
      h.p
        .class(factNote)
        .children(
          credits.paying
            ? h.span.class("text-ink").children("Paying now, included use has run out")
            : "Not in use",
        ),
    );
}

function ResetsFact<M>(h: Html.H<M>, resets: readonly LimitReset[], now: number) {
  const { available, kinds } = describeResets(resets, now);

  return h.li.class("min-w-0").children(
    FactHeading(h, {
      label: "Limit resets",
      value: `${wholeNumber.format(available)} available`,
    }),
    h.p.class(factNote).children(
      kinds.map(({ name, expiries }, index) =>
        h.span.key(name).children(
          index > 0 && " · ",
          name,
          expiries.length > 0 && ", expires ",
          expiries.flatMap(({ soon, text }, position) => [
            position > 0 && ", ",
            h.span.class(soon ? "font-semibold text-ink" : "").children(text),
          ]),
        ),
      ),
    ),
  );
}

export const LimitsStrip = Html.component({
  name: "LimitsStrip",
  props: Schema.Struct({ owner: Schema.String }),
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
              const { tool, plan, windows, readAt, homes } = account;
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
                      "col-span-2 grid min-w-0 grid-cols-[minmax(0,1fr)] gap-x-6 gap-y-2 sm:grid-cols-[repeat(auto-fill,minmax(16rem,1fr))] lg:col-span-1 lg:col-start-2 lg:row-start-1",
                    )
                    .children(
                      windows.map((window, index) =>
                        WindowFact(h, window, now.value).key(String(index)),
                      ),
                      credits && CreditsFact(h, credits).key("credits"),
                      resets.length > 0 && ResetsFact(h, resets, now.value).key("resets"),
                    ),
                );
            }),
          ),
        );
    },
  })
  .pipe(Component.provide(Now.layer));
