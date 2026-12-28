import { AppRoute } from "#/app/routes.ts";
import { formatShortDuration } from "#/ui/formatDuration.ts";

import { percent } from "../usage/usageLabels.ts";
import { InsightTip } from "./InsightTip.ts";

import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";

import type { ActivityExample } from "@fleetfrog/protocol/domain/activityReport";

export const sampleSize = 10;
export const missing = "–";
const whole = new Intl.NumberFormat(undefined, { style: "percent" });
const points = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });

export function failureRate({ known, failed }: { known: number; failed: number }) {
  if (known === 0) {
    return missing;
  }

  if (known < sampleSize) {
    return `${failed} of ${known}`;
  }

  return failed > 0 && failed / known < 0.001 ? "<0.1%" : percent.format(failed / known);
}

export function duration(value: number | null) {
  if (value === null) {
    return missing;
  }

  return value === 0 ? "0s" : formatShortDuration(value, "narrow");
}

export type Change = { key: string; text: string; hint: string };

export function change(
  key: string,
  value: number | null,
  previous: number | null | undefined,
  period: string,
  format = (n: number) => n.toLocaleString(),
): Change | null {
  if (value === null || !previous) {
    return null;
  }

  const delta = Math.abs(value / previous - 1);
  const earlier = format(previous);
  const percentChange = delta < 0.005 ? "<1%" : whole.format(delta);

  return {
    key,
    text: delta === 0 ? "0%" : `${value > previous ? "↑" : "↓"} ${percentChange}`,
    hint: `${earlier} ${period}`,
  };
}

export function failureChange(
  key: string,
  current: { known: number; failed: number },
  prior: typeof current | undefined,
  period: string,
): Change | null {
  if (!prior || current.known < sampleSize || prior.known < sampleSize) {
    return null;
  }

  const delta = 100 * (current.failed / current.known - prior.failed / prior.known);

  const pointChange = Math.abs(delta) < 0.05 ? "<0.1" : points.format(Math.abs(delta));

  return {
    key,
    text: delta === 0 ? "0 pp" : `${delta > 0 ? "↑" : "↓"} ${pointChange} pp`,
    hint: `${failureRate(prior)} ${period}`,
  };
}

export function compared<M>(
  h: Html.H<M>,
  value: string,
  delta: Change | null,
  link?: { href: string; action: string },
) {
  const muted = delta?.text === value;

  return delta
    ? InsightTip(h, {
        key: delta.key + (muted ? "-change" : "-value"),
        props: { text: value, hint: delta.hint, muted, ...(link && { link }) },
      })
    : value;
}

export function difference<M>(h: Html.H<M>, delta: Change | null) {
  return delta && compared(h, delta.text, delta);
}

export type ReportView<M> = View.WithTags<
  M,
  { route: Extract<AppRoute, { _tag: "Insights" }> },
  Html.Elements
>;

export function example<M>(
  h: ReportView<M>,
  value: string,
  source: ActivityExample | null,
  label: string,
  delta: Change | null = null,
) {
  if (source === null) {
    return compared(h, value, delta);
  }

  const { session, from, numbering } = source;

  const href = AppRoute.Session.href({
    params: { session },
    search: {
      at: from,
      ...(numbering !== undefined && { numbering }),
      from: "insights",
      insights: h.props.route.search,
    },
  });

  if (delta) {
    return compared(h, value, delta, { href, action: label });
  }

  return h.a
    .attrs({
      href,
      title: label,
      "aria-label": `${value}, ${label}`,
    })
    .class(
      "inline-flex min-h-7 items-center justify-start relative after:absolute after:inset-y-0 after:start-0 after:min-w-6 rounded-sm text-accent-text underline decoration-dotted underline-offset-4 hover:decoration-solid",
    )
    .children(value);
}
