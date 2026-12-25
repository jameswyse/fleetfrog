import { ChevronRight } from "lucide";

import { Icon } from "./Icon.ts";

import type { Html } from "effect/ui/html";

export function forwardLink<M>(h: Html.H<M>, href: string, text: string) {
  return h.a
    .attr("href", href)
    .class(
      "ms-auto inline-flex min-h-7 shrink-0 items-center gap-1 rounded font-medium text-accent-text max-xs:ms-0 max-xs:shrink hover:underline",
    )
    .children(text, Icon(h, ChevronRight, "size-3.75 rtl:-scale-x-100"));
}
