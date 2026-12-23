import { amountFigure, isMinimum } from "./usageLabels.ts";

import type { Html } from "effect/ui/html";

import type { Amount, UsageMeasure } from "./usageView.ts";

export function MinimumFigure<M>(h: Html.H<M>, figure: string) {
  return h.span
    .class("relative whitespace-nowrap")
    .children(
      h.span.class("sr-only").children("At least "),
      figure,
      h.span
        .attr("aria-hidden", "true")
        .class("inline-block w-0 text-[max(0.65em,0.8125rem)] font-normal")
        .children("+"),
    );
}

export function AmountFigure<M>(
  h: Html.H<M>,
  {
    measure,
    amount,
    size = "compact",
  }: {
    readonly measure: UsageMeasure;
    readonly amount: Amount;
    readonly size?: "compact" | "whole";
  },
) {
  const figure = amountFigure(measure, amount, size);

  return isMinimum(amount) ? MinimumFigure(h, figure) : figure;
}
