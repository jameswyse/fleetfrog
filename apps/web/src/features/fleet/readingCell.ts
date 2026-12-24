import { TriangleAlert } from "lucide";

import { Icon } from "#/ui/Icon.ts";

import { overviewCell } from "../overview/OverviewTable.ts";
import { Gauge } from "./Gauge.ts";
import { readingIcons, readingLabels } from "./readingLabels.ts";
import { percent } from "./systemFormat.ts";

import type { Html } from "effect/ui/html";

import type { ReadingMetric } from "./readingSeries.ts";

export function readingCell<M>(
  h: Html.H<M>,
  options: {
    readonly reading: ReadingMetric;
    readonly compact: boolean;
    readonly share: number | null;
    readonly unread: string;
    readonly problem: boolean;
    readonly amount: string | null;
    readonly keepsAmount?: boolean;
    readonly warning?: string | null;
  },
) {
  const {
    reading,
    compact,
    share,
    unread,
    problem,
    amount,
    keepsAmount = false,
    warning = null,
  } = options;

  return h.span
    .key(reading)
    .class(
      overviewCell +
        "col-span-2 @max-machines:self-start " +
        (compact
          ? "@machines:grid @machines:grid-cols-[3.75rem_minmax(0,1fr)] @machines:items-center @machines:gap-x-2"
          : "@min-[64rem]:grid @min-[64rem]:grid-cols-[3.75rem_minmax(0,1fr)] @min-[64rem]:items-center @min-[64rem]:gap-x-2"),
    )
    .children(
      h.span
        .class(
          "flex items-baseline justify-between gap-2 " +
            (compact ? "@max-machines:mb-1" : "@max-[64rem]:mb-1.5"),
        )
        .children(
          h.span
            .class("self-center text-ink-muted @md:hidden")
            .children(Icon(h, readingIcons[reading], "size-3.75")),
          h.span
            .class("text-ink-muted @max-md:sr-only @machines:sr-only")
            .children(readingLabels[reading] + " "),
          share === null
            ? h.span
                .class("text-ink-muted")
                .children(
                  h.span.attr("aria-hidden", "true").children("–"),
                  h.span.class("sr-only").children(unread),
                )
            : h.span
                .class(
                  "flex items-center gap-1 font-semibold tabular-nums @machines:text-[0.9375rem] " +
                    (problem ? "text-danger" : ""),
                )
                .children(
                  problem && Icon(h, TriangleAlert, "size-3.5"),
                  percent.format(share),
                  problem && h.span.class("sr-only").children("nearly full"),
                ),
        ),
      share !== null && Gauge(h, { share, problem }),
      amount !== null &&
        (keepsAmount || !compact) &&
        h.span
          .class(
            "col-span-2 truncate text-[0.8125rem] leading-snug text-ink-muted @max-machines:mt-1 " +
              (keepsAmount ? "block" : "hidden @min-[64rem]:block"),
          )
          .children(amount),
      warning !== null &&
        h.span
          .class(
            "col-span-2 flex items-start gap-1 text-[0.8125rem] leading-snug font-medium text-danger",
          )
          .children(
            Icon(h, TriangleAlert, "mt-0.5 size-3.5 shrink-0"),
            h.span.class("min-w-0 wrap-anywhere").children(warning),
          ),
    );
}
