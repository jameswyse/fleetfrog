import { ArrowUpRight } from "lucide";

import { Icon } from "./Icon.ts";

import type { Html } from "effect/ui/html";

const guides = "https://github.com/jameswyse/fleetfrog/blob/HEAD/docs/";

export function guideLink<M>(h: Html.H<M>, text: string, page: string) {
  return h.a
    .attrs({ href: guides + page, target: "_blank", rel: "noreferrer" })
    .class("inline-flex items-center gap-1 text-sm font-medium text-accent-text hover:underline")
    .children(
      text,
      Icon(h, ArrowUpRight, "size-3.5"),
      h.span.class("sr-only").children(" (opens in a new tab)"),
    );
}
