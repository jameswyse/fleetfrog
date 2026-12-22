import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component } from "effect/ui";
import { Html } from "effect/ui/html";

import { currentFleet, fleetQuery } from "#/rpc/fleetQuery.ts";
import { loadedValue } from "#/rpc/keepLoaded.ts";
import { AgentIcon } from "#/ui/AgentIcon.ts";
import { formatRelative } from "#/ui/formatRelativeTime.ts";
import { Now } from "#/ui/RelativeTime.ts";

import { Gauge } from "../fleet/Gauge.ts";
import { LiveProjects } from "../projects/projectCommands.ts";
import { describePlan, describeReset, describeWindow, tellApart } from "./limitsView.ts";
import { ReadLimits } from "./readLimits.ts";
import { agentName, groupName } from "./usageLabels.ts";

const nearlyUsed = 90;

const wholePercent = new Intl.NumberFormat(undefined, {
  style: "percent",
  maximumFractionDigits: 0,
});

export const LimitsStrip = Html.component({
  name: "LimitsStrip",
  props: Schema.Struct({ owner: Schema.String }),
  model: Schema.Null,
  message: Schema.Never,
  queries: {
    fleet: fleetQuery,
    now: { query: Now, args: () => ({}) },
    limits: { query: ReadLimits, args: ({ props: { owner } }) => ({ owner }) },
    projects: { query: LiveProjects, args: ({ props: { owner } }) => ({ owner, visit: 0 }) },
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

              const details = [
                plan === null ? null : describePlan(plan),
                place,
                `checked ${formatRelative(readAt, now.value)}`,
              ].filter((detail) => detail !== null);

              return h.li
                .key(JSON.stringify([tool, machine, home]))
                .class(
                  "grid grid-cols-[minmax(0,1fr)] gap-x-8 gap-y-2 py-2.5 lg:grid-cols-[18rem_minmax(0,1fr)] lg:items-center",
                )
                .children(
                  h.div
                    .class("flex min-w-0 items-start gap-2.5")
                    .children(
                      AgentIcon(h, tool, "mt-0.5"),
                      h.div
                        .class("flex min-w-0 flex-wrap items-baseline gap-x-2")
                        .children(
                          h.h2.class("font-semibold").children(agentName(tool)),
                          h.p
                            .class("text-[0.8125rem] wrap-anywhere text-ink-muted empty:hidden")
                            .children(details.join(" · ")),
                        ),
                    ),
                  h.ul
                    .class(
                      "grid min-w-0 grid-cols-[minmax(0,1fr)] gap-x-8 gap-y-2 sm:grid-cols-[repeat(auto-fill,minmax(17rem,1fr))]",
                    )
                    .children(
                      windows.map((window, index) => {
                        const { over, text } = describeReset(window, now.value);

                        return h.li
                          .key(String(index))
                          .class("space-y-1.5")
                          .children(
                            h.div
                              .class("flex flex-wrap items-baseline gap-x-2")
                              .children(
                                h.span.class("font-medium").children(describeWindow(window)),
                                h.span.class("grow text-[0.8125rem] text-ink-muted").children(text),
                                !over &&
                                  h.span
                                    .class("font-semibold whitespace-nowrap tabular-nums")
                                    .children(
                                      `${wholePercent.format(window.usedPercent / 100)} used`,
                                    ),
                              ),
                            Gauge(h, {
                              share: over ? 0 : Math.min(1, window.usedPercent / 100),
                              problem: window.usedPercent >= nearlyUsed,
                              ticks: false,
                            }),
                          );
                      }),
                    ),
                );
            }),
          ),
        );
    },
  })
  .pipe(Component.provide(Now.layer));
