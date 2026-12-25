import { TriangleAlert } from "lucide";

import { Icon } from "#/ui/Icon.ts";

import type { Html } from "effect/ui/html";

export function FailureNotice<M>(h: Html.H<M>, failure: string | null) {
  return h.div
    .attr("role", "status")
    .class("empty:sr-only")
    .children(
      failure !== null &&
        h.p
          .class("flex gap-3 bg-danger-soft px-5 py-4 max-xs:px-3 text-sm font-medium text-danger")
          .children(
            Icon(h, TriangleAlert, "mt-0.5 shrink-0"),
            h.span.class("min-w-0 wrap-anywhere").children(failure),
          ),
    );
}
