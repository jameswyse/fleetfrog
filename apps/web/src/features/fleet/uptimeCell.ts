import { overviewCell } from "../overview/OverviewTable.ts";

import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";

export function uptimeCell<M, R = never>(h: Html.H<M>, uptime: string | View.Content<M, R>) {
  return h.span
    .key("uptime")
    .class(overviewCell + "col-span-6 tabular-nums")
    .children(
      h.span.class("text-ink-muted @machines:sr-only").children("Uptime "),
      h.span
        .class("font-medium @machines:block @machines:leading-tight @machines:text-balance")
        .children(uptime),
    );
}
