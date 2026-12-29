import type { Html } from "effect/ui/html";

export function stepCount(step: 1 | 2 | 3) {
  return "Step " + String(step) + " of 3";
}

export function stepLabel<M>(h: Html.H<M>, step: 1 | 2 | 3) {
  return h.span
    .attr("aria-hidden", "true")
    .class("text-sm font-normal whitespace-nowrap text-ink-muted md:hidden")
    .children(stepCount(step));
}
