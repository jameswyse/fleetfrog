import { ChevronDown } from "lucide";

import { forwardLink } from "#/ui/forwardLink.ts";
import { Icon } from "#/ui/Icon.ts";
import { plural } from "#/ui/plural.ts";

import { AmountFigure } from "../usage/AmountFigure.ts";
import { amountText, compactNumber, money, shortMoney } from "../usage/usageLabels.ts";
import { InsightTrend } from "./InsightTrend.ts";
import {
  change,
  compared,
  difference,
  type Change,
  duration,
  failureRate,
  missing,
} from "./measures.ts";

import type { Html } from "effect/ui/html";

import type { InsightOverview, InsightsReport } from "@fleetfrog/protocol/domain/insights";

import type { UsageDays } from "../usage/usageView.ts";

const labels = { worked: "Time worked", cost: "Estimated API cost" };

const figureTarget =
  "@max-[36rem]/page:[&_button]:mt-[min(0px,1lh-44px)] @max-[36rem]/page:[&_button]:pt-[max(0px,44px-1lh)]";

export function InsightTotals<M>(
  h: Html.H<M>,
  {
    period,
    report,
    calls,
    callsFailed,
    usage,
    sessions,
    totalsOpen,
    onToggle,
    trends,
  }: {
    period: string;
    report: (InsightOverview & UsageDays) | null;
    calls: InsightsReport | null;
    callsFailed: boolean;
    usage: string;
    sessions: string | null;
    totalsOpen: boolean;
    onToggle: M;
    trends: boolean;
  },
) {
  const now = report?.current;
  const prior = report?.previous;

  const comparison = (value: Change | null) =>
    h.div.class("min-h-5 text-[0.8125rem] text-ink-muted").children(difference(h, value));

  const pending = h.span
    .class("text-sm font-normal tracking-normal text-ink-muted")
    .children("Loading…");

  const count = (
    label: string,
    value: number | null | undefined,
    before: number | undefined,
    { format, href }: { format?: Intl.NumberFormat; href?: string | null } = {},
  ) => {
    const figure =
      typeof value === "number" ? (format?.format(value) ?? value.toLocaleString()) : null;

    const delta = value !== undefined ? change(label, value, before, period) : null;

    if (
      delta &&
      format &&
      value !== null &&
      value !== undefined &&
      figure !== value.toLocaleString()
    ) {
      delta.hint = `${value.toLocaleString()} · ${delta.hint}`;
    }

    return h.div
      .key(label)
      .class("min-w-0 space-y-1")
      .children(
        h.dt
          .class("inline-flex min-h-7 items-center")
          .children(href ? forwardLink(h, href, label) : label),
        h.dd
          .class("text-xl font-semibold tracking-tight wrap-anywhere sm:text-2xl", figureTarget)
          .attr("title", delta ? undefined : value?.toLocaleString())
          .children(figure ? compared(h, figure, delta) : value === null ? missing : pending),
        h.dd
          .class(
            delta &&
              "@max-[36rem]/page:mb-[min(0px,1.75rem-44px)] @max-[36rem]/page:[&_button]:pb-[max(0px,44px-1.25rem)]",
          )
          .children(comparison(delta)),
      );
  };

  const headline = (measure: keyof typeof labels) => {
    const cost = measure === "cost";
    const amount = { value: now?.cost ?? 0, unpriced: now?.unpriced ?? 0 };

    const estimate = now?.cost === null && !now.unpriced ? null : amount;
    const costFigure = estimate ? AmountFigure(h, { measure: "cost", amount: estimate }) : missing;

    const delta =
      !now || !prior || (cost && (now.unpriced || prior.unpriced))
        ? null
        : change(measure, now[measure], prior[measure], period, cost ? money : duration);

    const figure = cost ? costFigure : duration(now?.worked ?? null);
    const text = cost ? shortMoney(amount.value) : duration(now?.worked ?? null);

    if (delta && cost && text !== money(amount.value)) {
      delta.hint = `${money(amount.value)} · ${delta.hint}`;
    }

    return h.div
      .key(measure)
      .class("@container flex-1 min-w-0 p-4 @max-[16rem]/page:px-2 sm:p-5")
      .children(
        h.div
          .class(
            "flex flex-wrap items-center gap-x-6 gap-y-2 @max-[36rem]/page:gap-x-3 @max-[36rem]/page:gap-y-[16px] @max-[15rem]:flex-col @max-[15rem]:items-stretch",
          )
          .children(
            h.div.class("min-w-0 space-y-1").children(
              h.h2.class("font-medium").children(labels[measure]),
              h.div
                .class(
                  "text-2xl font-semibold tracking-tight wrap-anywhere @min-[22rem]:text-3xl",
                  figureTarget,
                )
                .attr(
                  "title",
                  !delta && cost && now && estimate ? amountText("cost", estimate) : undefined,
                )
                .children(!now ? pending : delta ? compared(h, text, delta) : figure),
              h.div
                .class(
                  "flex min-h-7 flex-wrap items-center gap-x-2",
                  (cost || delta) &&
                    "@max-[36rem]/page:mb-[min(0px,1.75rem-44px)] @max-[36rem]/page:[&_:is(button,a)]:pb-[max(0px,44px-1.75rem)]",
                )
                .children(comparison(delta), cost && forwardLink(h, usage, "Usage")),
            ),
            trends &&
              h.div.class("min-w-0 flex-1 min-h-22").children(
                report &&
                  InsightTrend(h, {
                    key: measure,
                    props: { measure, from: report.from, to: report.to, days: report.days },
                  }),
              ),
          ),
      );
  };

  const sum = (data: InsightsReport["current"] | undefined) =>
    data?.tools.reduce((total, row) => total + row.count, 0);

  const outcomes = calls?.current.tools.reduce<{ known: number; denied: number | null }>(
    ({ known, denied }, row) => ({
      known: known + row.known,
      denied: row.denied === undefined || denied === null ? null : denied + row.denied,
    }),
    { known: 0, denied: 0 },
  );

  const sessionCount = now && plural(now.sessions, "session");

  return h.section
    .attr("aria-label", "Activity totals")
    .attr("aria-busy", report ? undefined : "true")
    .class(
      "rounded-xl border border-line bg-surface tabular-nums @max-[36rem]/page:[&_button]:after:hidden",
    )
    .children(
      h.div
        .class(
          "flex flex-col divide-y divide-line @min-[48rem]/page:flex-row @min-[48rem]/page:divide-x @min-[48rem]/page:divide-y-0",
        )
        .children(headline("worked"), headline("cost")),
      h.div
        .class(
          "flex flex-wrap items-start justify-between gap-x-2 border-t border-line px-4 @max-[16rem]/page:px-2 @min-[36rem]/page:hidden",
        )
        .children(
          sessionCount &&
            h.div
              .class(
                "flex min-h-[44px] min-w-0 flex-1 flex-wrap items-center gap-x-1 wrap-anywhere",
              )
              .children(
                sessions
                  ? forwardLink(h, sessions, sessionCount).class("ms-0! max-w-full")
                  : sessionCount,
                totalsOpen &&
                  prior &&
                  comparison(change("Sessions", now.sessions, prior.sessions, period)),
              ),
          h.button
            .attrs({ type: "button", "aria-expanded": totalsOpen ? "true" : "false" })
            .class(
              "ms-auto inline-flex items-center gap-2 text-start font-medium text-ink-muted hover:text-ink @max-[16rem]/page:ms-0 @max-[16rem]/page:w-full @max-[16rem]/page:justify-between",
            )
            .on("click", onToggle)
            .children(
              "More totals",
              Icon(h, ChevronDown, totalsOpen ? "size-4 rotate-180" : "size-4"),
            ),
        ),
      h.dl
        .class(
          "grid grid-cols-3 gap-3 border-t border-line p-4 @max-[16rem]/page:grid-cols-1 @max-[16rem]/page:px-2 @max-[21rem]/page:[&_dt]:min-h-10 max-xs:[&_dt]:text-[0.8125rem] @max-[36rem]/page:[&_dd]:wrap-anywhere @min-[36rem]/page:grid-cols-4 @min-[36rem]/page:gap-4 sm:p-5",
          !totalsOpen && "@max-[36rem]/page:hidden",
        )
        .children(
          count("Sessions", now?.sessions, prior?.sessions, { href: sessions }).class(
            "@max-[36rem]/page:hidden",
          ),
          count(
            "Tool calls",
            sum(calls?.current) ?? (callsFailed ? null : undefined),
            sum(calls?.previous),
          ),
          h.div
            .class("min-w-0 space-y-1")
            .children(
              h.dt.class("inline-flex min-h-7 items-center").children("Refusal rate"),
              h.dd
                .class("text-xl font-semibold tracking-tight sm:text-2xl")
                .children(
                  !outcomes
                    ? callsFailed
                      ? missing
                      : pending
                    : outcomes.denied === null
                      ? missing
                      : failureRate({ known: outcomes.known, failed: outcomes.denied }),
                ),
            ),
          count("Tokens", now?.tokens, prior?.tokens, { format: compactNumber }),
        ),
    );
}
