import { statusDot } from "./statusDot.ts";

import type { Html } from "effect/ui/html";

export function statusLabel<M>(
  h: Html.H<M>,
  {
    running,
    className = "",
    children,
  }: { readonly running: boolean; readonly className?: string; readonly children: string },
) {
  return h.span
    .class(
      `flex items-center gap-2 font-medium whitespace-nowrap ${className} ` +
        (running ? "text-clean" : "text-ink-muted"),
    )
    .children(statusDot(h, { running, className: "size-2" }), children);
}
