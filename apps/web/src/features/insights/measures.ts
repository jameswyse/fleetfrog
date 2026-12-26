import { AppRoute } from "#/app/routes.ts";
import { formatShortDuration } from "#/ui/formatDuration.ts";

import type { Html } from "effect/ui/html";

import type { ActivityExample } from "@fleetfrog/protocol/domain/activityReport";

export const sampleSize = 10;
export const missing = "–";
const whole = new Intl.NumberFormat(undefined, { style: "percent", signDisplay: "exceptZero" });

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

export function example<M>(
  h: Html.H<M>,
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
        search: { at: from, ...(numbering !== undefined && { numbering }), from: "insights" },
      }),
      title: label,
      "aria-label": `${value}, ${label}`,
    })
    .class(
      "inline-flex min-h-7 min-w-6 items-center justify-end rounded-sm text-accent-text underline decoration-dotted underline-offset-4 hover:decoration-solid",
    )
    .children(value);
}
