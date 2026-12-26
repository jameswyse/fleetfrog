import { AppRoute } from "#/app/routes.ts";
import { formatShortDuration } from "#/ui/formatDuration.ts";

import { percent } from "../usage/usageLabels.ts";

import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";

import type { ActivityExample } from "@fleetfrog/protocol/domain/activityReport";

export const sampleSize = 10;
export const missing = "–";
const whole = new Intl.NumberFormat(undefined, { style: "percent", signDisplay: "exceptZero" });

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

export function change(value: number | null, previous: number | null | undefined) {
  if (value === null || !previous) {
    return null;
  }

  return whole.format(value / previous - 1);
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
) {
  if (source === null) {
    return value;
  }

  const { session, from, numbering } = source;

  return h.a
    .attrs({
      href: AppRoute.Session.href({
        params: { session },
        search: {
          at: from,
          ...(numbering !== undefined && { numbering }),
          from: "insights",
          insights: h.props.route.search,
        },
      }),
      title: label,
      "aria-label": `${value}, ${label}`,
    })
    .class(
      "inline-flex min-h-7 items-center justify-start relative after:absolute after:inset-y-0 after:start-0 after:min-w-6 rounded-sm text-accent-text underline decoration-dotted underline-offset-4 hover:decoration-solid",
    )
    .children(value);
}
