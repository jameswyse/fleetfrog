import { ArrowUpRight } from "lucide";

import { Icon } from "#/ui/Icon.ts";

import type { Html } from "effect/ui/html";

const guide = "https://github.com/jameswyse/fleetfrog/blob/HEAD/docs/mcp.md";

export function guideLink<M>(h: Html.H<M>, text: string, section = "") {
  return h.a
    .attrs({ href: guide + section, target: "_blank", rel: "noreferrer" })
    .class("inline-flex items-center gap-1 text-sm font-medium text-accent-text hover:underline")
    .children(
      text,
      Icon(h, ArrowUpRight, "size-3.5"),
      h.span.class("sr-only").children(" (opens in a new tab)"),
    );
}
