import type { Html } from "effect/ui/html";

export function statusDot<M>(
  h: Html.H<M>,
  { running, className = "" }: { readonly running: boolean; readonly className?: string },
) {
  return h.span
    .attr("aria-hidden", "true")
    .class(
      `shrink-0 rounded-full ${className} ` +
        (running ? "bg-clean" : "border-[1.5px] border-ink-muted bg-surface"),
    );
}

export const cornerDot = "absolute -end-0.5 -bottom-0.5 size-2.75 outline-2 outline-surface";
