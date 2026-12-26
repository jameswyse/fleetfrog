import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Gauge as GaugeIcon, RefreshCw, TriangleAlert } from "lucide";

import { currentFleet, fleetQuery } from "#/rpc/fleetQuery.ts";
import { loadedValue } from "#/rpc/keepLoaded.ts";
import { agentNames } from "#/ui/agentNames.ts";
import { AgentIcon } from "#/ui/BrandIcon.ts";
import { agentBrands } from "#/ui/brands.ts";
import { Button, Spinner } from "#/ui/Button.ts";
import { clearsAppHeader } from "#/ui/clearsAppHeader.ts";
import { formatRelative } from "#/ui/formatRelativeTime.ts";
import { Gauge } from "#/ui/Gauge.ts";
import { guideLink } from "#/ui/guideLink.ts";
import { Icon } from "#/ui/Icon.ts";
import { pageLoadingMark } from "#/ui/Loading.ts";
import { RefreshNotice } from "#/ui/RefreshNotice.ts";
import { Now } from "#/ui/RelativeTime.ts";
import { titleHeading, unclippedBody } from "#/ui/sectionBand.ts";
import { brandPaint } from "#/ui/seriesColors.ts";
import { AccountLimits, creditsAndResetsAt, paceWhenRead } from "@fleetfrog/protocol/domain/limits";
import { limitWindowName } from "@fleetfrog/protocol/domain/limitWindowName";

import { machineNameIn } from "../projects/machineNameIn.ts";
import { LiveProjects } from "../projects/projectCommands.ts";
import { wholeNumber } from "../usage/usageLabels.ts";
import {
  describeAvailableResets,
  describeBalance,
  describeCheck,
  describeReset,
  describeRunOut,
  describeSpending,
  outcomeFor,
  refreshOutcomes,
  tellApart,
} from "./limitsView.ts";
import { readLimitsAgain, ReadLimits, RefreshLimits } from "./readLimits.ts";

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

function FactHeading<M>(
  h: Html.H<M>,
  label: string,
  value: string | null,
  { problem = false }: { readonly problem?: boolean } = {},
) {
  return h.div
    .class("flex flex-wrap items-baseline justify-between gap-x-2")
    .children(
      h.span.class("min-w-0 font-medium wrap-anywhere max-xs:wrap-break-word").children(label),
      value !== null &&
        h.span
          .class(
            "flex shrink-0 items-baseline gap-1 font-semibold whitespace-nowrap tabular-nums " +
              (problem ? "text-danger" : ""),
          )
          .children(problem && Icon(h, TriangleAlert, "size-3.5 self-center"), value),
    );
}

const fact = "row-span-3 grid min-w-0 grid-cols-[minmax(0,1fr)] grid-rows-subgrid gap-y-1";
const factNote = "row-start-3 text-[0.8125rem] leading-5";

function TimePassedMark<M>(h: Html.H<M>, passed: number) {
  const x = `${passed * 100}%`;

  return h.svg
    .attr("aria-hidden", "true")
    .class("absolute inset-x-0 -top-0.75 h-3 w-full overflow-visible")
    .children(
      h.rect
        .attrs({ x, width: "6", height: "12", transform: "translate(-3)" })
        .class("fill-surface"),
      h.rect.attrs({ x, width: "2", height: "12", transform: "translate(-1)" }).class("fill-ink"),
    );
}

function WindowFact<M>(
  h: Html.H<M>,
  window: LimitWindow,
  { tool, readAt }: Pick<AccountLimits, "tool" | "readAt">,
  now: number,
) {
  const { over, text } = describeReset(window, now);
  const pace = paceWhenRead(window, readAt, now);
  const problem = !over && window.usedPercent >= nearlyUsed;

  return h.li.class(fact).children(
    FactHeading(
      h,
      limitWindowName(window),
      over ? null : `${wholePercent.format(window.usedPercent / 100)} used`,
      { problem },
    ),
    h.div.class("relative").children(
      Gauge(h, {
        share: over ? 0 : Math.min(1, window.usedPercent / 100),
        problem: false,
        fill: brandPaint(agentBrands[tool]).fill,
        ticks: false,
      }),
      pace && TimePassedMark(h, pace.passed),
      pace &&
        h.span.class("sr-only").children(`${wholePercent.format(pace.passed)} of the time passed`),
    ),
    h.div.class(`${factNote} text-ink-muted ${window.minutes === null ? "" : "min-h-10"}`).children(
      h.p.children(text),
      pace?.runsOutAt &&
        h.p.class("font-medium text-ink").children(
          h.span.class("max-sm:sr-only").children(describeRunOut(pace.runsOutAt, now, "about ")),
          h.span
            .attr("aria-hidden", "true")
            .class("sm:hidden")
            .children(describeRunOut(pace.runsOutAt, now, "~")),
        ),
    ),
  );
}

function CreditsFact<M>(h: Html.H<M>, credits: LimitCredits) {
  return h.li
    .class(fact)
    .children(
      FactHeading(h, "Credits", describeBalance(credits)),
      credits.paying && h.p.class(factNote).children("Plan limit reached, using credits"),
    );
}

function SpendingFact<M>(h: Html.H<M>, spending: LimitSpending) {
  const { spent, note } = describeSpending(spending);

  return h.li
    .class(fact)
    .children(
      FactHeading(h, "Spent", spent),
      h.p.class(`${factNote} text-ink-muted`).children(note),
    );
}

function ResetsFact<M>(h: Html.H<M>, resets: readonly LimitReset[], now: number) {
  const { available, detailed, undetailed } = describeAvailableResets(resets, now);

  return h.li.class(fact).children(
    FactHeading(h, "Resets", `${wholeNumber.format(available)} available`),
    h.ul.class(`${factNote} wrap-anywhere text-ink-muted`).children(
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

const Refresh = UiSchema.TaggedEnum({
  Idle: {},
  Running: { before: Schema.Array(AccountLimits) },
  Finished: { outcomes: Schema.Array(AccountLimits) },
  Failed: {},
});

const Message = UiSchema.TaggedEnum({
  Refreshed: {},
  Asked: { asked: Schema.Boolean },
  Received: { limits: Schema.Array(AccountLimits) },
  LostHub: {},
  Retried: {},
});

const pageClass = `${clearsAppHeader} w-full px-4 py-5 text-sm sm:px-8 sm:py-6`;

function NoLimits<M>(h: Html.H<M>) {
  return h.div
    .class("mx-auto flex max-w-md flex-col items-center gap-3 py-20 text-center")
    .children(
      Icon(h, GaugeIcon, "size-8 text-ink-muted"),
      h.h2.class("text-lg font-semibold").children("No plan limits found"),
      h.p
        .class("text-ink-muted")
        .children(
          "Limits appear here for Claude Code, Codex and Grok Build plans you’ve used in the last week, and for Antigravity plans that T3 Code shows. Their machines need to allow sessions.",
        ),
      guideLink(h, "Find a missing plan", "limits.md#if-a-plan-is-missing"),
    );
}

export const LimitsView = Html.component({
  name: "LimitsPage",
  props: Schema.Struct({ owner: Schema.String }),
  model: Schema.Struct({ refresh: Refresh }),
  message: Message,
  queries: {
    fleet: fleetQuery,
    now: { query: Now, args: () => ({}) },
    limits: {
      query: ReadLimits,
      args: ({ props: { owner } }) => ({ owner }),
      onChange: (result) => {
        if (AsyncResult.isSuccess(result)) {
          return Message.Received({ limits: result.value });
        }

        return AsyncResult.isFailure(result) ? Message.LostHub() : undefined;
      },
    },
    projects: { query: LiveProjects, args: ({ props: { owner } }) => ({ owner }) },
  },
})
  .make({
    init: () => ({ refresh: Refresh.Idle() }),
    update: {
      Refreshed: ($) =>
        $.evolve({
          refresh: Refresh.Running({ before: loadedValue($.queries.limits) ?? [] }),
        }).run(Command.map(RefreshLimits.make({ owner: $.props.owner }), Message.Asked)),
      Asked: ($, { asked }) => (asked ? $.model : $.evolve({ refresh: Refresh.Failed() })),
      Received: ($, { limits }) => {
        const { refresh } = $.model;

        return refresh._tag === "Running" && !limits.some(({ check }) => check === "reading")
          ? $.evolve({
              refresh: Refresh.Finished({ outcomes: refreshOutcomes(refresh.before, limits) }),
            })
          : $.model;
      },
      LostHub: ($) =>
        $.model.refresh._tag === "Running" ? $.evolve({ refresh: Refresh.Failed() }) : $.model,
      Retried: ($) => $.run(readLimitsAgain.make({})),
    },
    view: (h, { refresh }) => {
      const { now, projects, fleet } = h.queries;
      const limits = loadedValue(h.queries.limits);

      const page = h.div
        .class(pageClass)
        .children(
          h.h1.attrs({ tabindex: "-1", autofocus: "" }).class("sr-only").children("Limits"),
        );

      if (limits === null && AsyncResult.isFailure(h.queries.limits)) {
        return page.children(
          h.div.class("flex flex-col items-center gap-3 py-16 text-ink-muted").children(
            h.p.attr("role", "alert").children("Unable to load plan limits."),
            Button(h, {
              disabled: h.queries.limits.waiting,
              focusableWhenDisabled: true,
              onPress: Message.Retried(),
            }).children("Try again"),
          ),
        );
      }

      if (limits === null || !AsyncResult.isSuccess(now)) {
        return page.children(pageLoadingMark(h));
      }

      const outdated = RefreshNotice(h, {
        subject: "this page",
        results: [h.queries.limits],
        onRetry: Message.Retried(),
      });

      if (limits.length === 0) {
        return page.children(outdated, NoLimits(h));
      }

      const names = {
        snapshot: AsyncResult.isSuccess(projects) ? projects.value : null,
        fleet: currentFleet(fleet),
      };

      const refreshing = refresh._tag === "Running";
      const failed = refresh._tag === "Failed";

      const marked = limits.some(({ windows, readAt }) =>
        windows.some((window) => paceWhenRead(window, readAt, now.value) !== null),
      );

      const placeOf = (account: AccountLimits, accounts: readonly AccountLimits[]) =>
        tellApart(account, accounts, (id) => machineNameIn(names, id));

      const describe = (
        account: AccountLimits,
        accounts: readonly AccountLimits[],
        check = account.check,
      ) => {
        const place = placeOf(account, accounts);
        const agent = agentNames[account.tool];

        return describeCheck(check, place === null ? agent : `${agent} on ${place}`);
      };

      const shownCheck = Refresh.match({
        Idle: () => () => null,
        Failed: () => () => null,
        Running: () => (account: AccountLimits) => describe(account, limits),
        Finished:
          ({ outcomes }) =>
          (account: AccountLimits) =>
            describe(account, limits, outcomeFor(account, outcomes)),
      })(refresh);

      const announcement = Refresh.match({
        Idle: () => null,
        Failed: () => "Couldn’t refresh",
        Running: () => "Checking plan limits.",
        Finished: ({ outcomes }) =>
          outcomes.flatMap((account) => describe(account, outcomes)?.full ?? []).join(" ") ||
          "Finished checking plan limits.",
      })(refresh);

      return page.children(
        outdated,
        h.section
          .attr("aria-labelledby", "plan-limits")
          .class("@container")
          .children(
            h.div.class(`${titleHeading} flex-wrap sm:px-5`).children(
              h.h2
                .attr("id", "plan-limits")
                .class("me-auto shrink-0 text-base font-semibold")
                .children("Plan limits"),
              h.p
                .attr("role", "status")
                .class(failed ? "min-w-0 truncate text-[0.8125rem] text-danger" : "sr-only")
                .children(announcement),
              marked &&
                h.p
                  .attr("aria-hidden", "true")
                  .class(
                    `shrink-0 items-center gap-1.5 text-[0.8125rem] text-ink-muted ${failed ? "hidden sm:flex" : "flex"}`,
                  )
                  .children(h.span.class("h-3 w-0.5 bg-ink"), "Time passed"),
              Button(h, {
                tone: "quiet",
                size: "compact",
                className: "-me-2.5 shrink-0",
                disabled: refreshing,
                focusableWhenDisabled: true,
                onPress: Message.Refreshed(),
              }).children(
                h.span
                  .class("grid size-4 place-items-center")
                  .children(refreshing ? Spinner(h) : Icon(h, RefreshCw, "size-3.5")),
                h.span.class("@max-[23rem]/page:sr-only").children("Refresh"),
              ),
            ),
            h.ul.class(`${unclippedBody} divide-y divide-line px-4 sm:px-5`).children(
              limits.map((account) => {
                const { tool, plan, windows, readAt, homes, payAsYouGo } = account;
                const [{ machine, home }] = homes;

                const place = placeOf(account, limits);

                const details = [plan, place].filter((detail) => detail !== null);
                const checked = shownCheck(account);
                const { credits, resets = [] } = creditsAndResetsAt(account, now.value);

                return h.li
                  .key(JSON.stringify([tool, machine, home]))
                  .class(
                    "grid grid-cols-[minmax(0,1fr)_8rem] gap-x-6 gap-y-2 py-2.5 lg:grid-cols-[12rem_minmax(0,1fr)_8rem] @max-[16rem]:grid-cols-[minmax(0,1fr)]",
                  )
                  .children(
                    h.div
                      .class("flex min-w-0 items-start gap-2.5")
                      .children(
                        AgentIcon(h, tool, "mt-0.5 size-4"),
                        h.div
                          .class("min-w-0")
                          .children(
                            h.h3.class("font-semibold").children(agentNames[tool]),
                            h.p
                              .class("text-[0.8125rem] wrap-anywhere text-ink-muted empty:hidden")
                              .children(details.join(" · ")),
                          ),
                      ),
                    h.p
                      .class(
                        "min-h-15 text-end text-[0.8125rem] leading-5 text-ink-muted tabular-nums lg:col-start-3 lg:row-start-1 @max-[16rem]:min-h-0 @max-[16rem]:text-start",
                      )
                      .children(
                        h.span.class("block").children("Checked "),
                        formatRelative(readAt, now.value),
                        checked &&
                          h.span
                            .attr("title", checked.full)
                            .class(`block ${refreshing ? "" : "font-medium text-ink"}`)
                            .children(checked.short),
                      ),
                    h.ul
                      .class(
                        "col-span-2 grid min-w-0 grid-cols-[minmax(0,1fr)] gap-x-4 gap-y-2 max-md:@min-[23rem]/page:grid-cols-2 sm:gap-x-6 md:grid-cols-3 lg:col-span-1 lg:col-start-2 lg:row-start-1 xl:grid-cols-4 @max-[16rem]:col-span-1 @max-[16rem]:grid-cols-[minmax(0,1fr)]",
                      )
                      .children(
                        windows.map((window, index) =>
                          WindowFact(h, window, account, now.value).key(String(index)),
                        ),
                        credits && CreditsFact(h, credits).key("credits"),
                        payAsYouGo && SpendingFact(h, payAsYouGo).key("spending"),
                        resets.length > 0 && ResetsFact(h, resets, now.value).key("resets"),
                      ),
                  );
              }),
            ),
          ),
      );
    },
  })
  .pipe(Component.provide(Now.layer));

export const LimitsPage = LimitsView.pipe(
  Component.provide([ReadLimits.layer, RefreshLimits.layer, LiveProjects.layer]),
);
