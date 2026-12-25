import { TriangleAlert } from "lucide";

import { Icon } from "./Icon.ts";

import type { Html } from "effect/ui/html";

export function caution<M>(h: Html.H<M>, text: string) {
  return h.div
    .class("flex items-start gap-2 text-sm font-medium")
    .children(Icon(h, TriangleAlert, "mt-0.5 shrink-0"), h.p.class("min-w-0").children(text));
}
