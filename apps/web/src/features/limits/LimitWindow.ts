import { TriangleAlert } from "lucide";

import { agentBrands } from "#/ui/brands.ts";
import { Icon } from "#/ui/Icon.ts";
import { brandPaint } from "#/ui/seriesColors.ts";
import { paceWhenRead } from "@fleetfrog/protocol/domain/limits";
import { limitWindowName } from "@fleetfrog/protocol/domain/limitWindowName";

import { describeReset, describeRunOut } from "./limitsView.ts";
import { ResetTime } from "./ResetTime.ts";

import type { Html } from "effect/ui/html";

import type { AccountLimits, LimitWindow } from "@fleetfrog/protocol/domain/limits";

export function WindowReading<M>(
  h: Html.H<M>,
  window: LimitWindow,
  { tool, readAt }: AccountLimits,
  now: number,
  { muted, key }: { readonly muted: boolean; readonly key: string },
) {
  const { over, text } = describeReset(window, now);
  const pace = muted ? null : paceWhenRead(window, readAt, now);
  const near = !muted && !over && window.usedPercent >= 90;
  const full = near && window.usedPercent >= 100;
  const left = Math.max(0, 100 - window.usedPercent);
  const fraction = left > 0 && left < 1;
  const remaining = fraction ? "<1%" : `${Math.floor(left)}%`;
  const fill = muted ? "bg-ink-muted" : brandPaint(agentBrands[tool]).swatch;

  return h.li.children(
    h.div
      .class("flex flex-wrap items-center justify-between gap-x-3")
      .children(
        h.h3.class("text-base font-semibold").children(limitWindowName(window)),
        window.resetsAt && text && ResetTime(h, { key, props: { at: window.resetsAt, text } }),
      ),
    over
      ? h.p.class("mt-2 text-ink-muted").children("Waiting for a new reading")
      : h.div
          .class(
            "limit-reading mt-2 flex flex-wrap items-center gap-x-4 gap-y-2 tabular-nums @min-[30rem]/window:mt-3",
          )
          .style({
            "--limit-left": String(left),
            "--limit-time": String(pace ? 100 - pace.passed * 100 : 0),
          })
          .children(
            h.span.class(near ? "text-danger" : "").children(
              h.span.class("sr-only").children(`${remaining} left`),
              h.span
                .attr("aria-hidden", "true")
                .class(
                  "flex min-w-32 items-baseline gap-1.5 text-base @min-[30rem]/window:min-w-36",
                )
                .children(
                  h.span
                    .class(
                      "limit-number text-3xl leading-tight font-semibold tracking-tight @min-[30rem]/window:text-4xl",
                    )
                    .children(h.span.children(remaining)),
                  "left",
                ),
            ),
            h.div
              .attr("aria-hidden", "true")
              .class(
                "relative my-1 h-7 min-w-[min(8rem,100%)] flex-1 rounded-md bg-fill-hover rtl:-scale-x-100 @min-[30rem]/window:h-8",
              )
              .children(
                h.div.class(`limit-fill h-full origin-left rounded-md ${fill}`),
                pace &&
                  h.span.class(
                    "limit-mark absolute -inset-y-1 w-0.5 rounded bg-ink ring-2 ring-surface",
                  ),
              ),
          ),
    (pace || near) &&
      h.div
        .class(
          "mt-2 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 text-[0.9375rem] font-medium @min-[30rem]/window:text-base",
        )
        .children(
          near &&
            h.span
              .class("flex items-baseline gap-1.5 text-danger")
              .children(
                Icon(h, TriangleAlert, "size-4 self-center"),
                full ? "Limit reached" : "Near limit",
              ),
          pace &&
            h.span
              .class("sr-only")
              .children(`${Math.round(100 - pace.passed * 100)}% of the time left`),
          pace &&
            (pace.runsOutAt
              ? [
                  h.span
                    .class(near ? "text-danger" : "text-changes")
                    .children(describeRunOut(pace.runsOutAt, now)),
                  h.span
                    .class("text-sm font-normal text-ink-muted")
                    .children(`${pace.difference}% ahead of pace`),
                ]
              : h.span.children(
                  pace.difference === 0 ? "On pace" : `${-pace.difference}% to spare`,
                )),
        ),
  );
}
