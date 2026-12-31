import { ChevronRight } from "lucide";

import { Icon } from "#/ui/Icon.ts";
import { RelativeTime } from "#/ui/RelativeTime.ts";
import { rowHighlight } from "#/ui/rowHighlight.ts";
import { sectionBody, titleHeading } from "#/ui/sectionBand.ts";

import type { DateTime } from "effect";
import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";

export const rowLink =
  "after:absolute after:inset-0 focus-visible:outline-none focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-accent";

export function panelRows<M, T, R = never>(
  h: Html.H<M>,
  options: {
    readonly items: ReadonlyArray<T>;
    readonly most: number;
    readonly draw: (item: T, className: string) => View.Content<M, R>;
  },
) {
  const { items, most, draw } = options;

  const rowClass =
    "relative wrap-anywhere max-xs:wrap-break-word " +
    rowHighlight +
    (items.length < most ? "" : "grow ");

  return h.ul
    .class(`${sectionBody} flex flex-1 flex-col`)
    .children(items.slice(0, most).map((item) => draw(item, rowClass)));
}

export function rowDetails<M, R = never>(
  h: Html.H<M>,
  options: {
    readonly id: string;
    readonly at: DateTime.Utc | null;
    readonly details: View.Input<M, R>;
  },
) {
  const { id, at, details } = options;

  return h.div
    .class("mt-0.5 flex items-end gap-x-3 text-[0.8125rem] text-ink-muted max-xs:flex-wrap")
    .children(
      h.div
        .class("flex min-w-0 flex-1 flex-wrap items-center gap-x-3 max-xs:basis-full")
        .children(details),
      at &&
        h.span
          .class("shrink-0 tabular-nums")
          .children(RelativeTime(h, { key: id, props: { at, format: "age" } })),
    );
}

export function overviewPanel<M, R = never>(
  h: Html.H<M>,
  options: {
    readonly id: string;
    readonly title: string;
    readonly href: string;
    readonly className?: string;
    readonly action?: View.Content<M>;
    readonly body: View.Content<M, R>;
  },
) {
  const { id, title, href, className = "", action, body } = options;

  return h.section
    .key(id)
    .attr("aria-labelledby", `overview-${id}`)
    .class("flex min-w-0 flex-col", className)
    .children(
      h.div.class(`${titleHeading} justify-between pe-1.5`).children(
        h.h3
          .attr("id", `overview-${id}`)
          .class("text-base font-semibold")
          .children(
            h.a
              .attr("href", href)
              .class(
                "inline-flex min-h-9 max-md:min-h-11 items-center gap-1 rounded hover:text-accent-text",
              )
              .children(
                title,
                Icon(h, ChevronRight, "size-4 shrink-0 text-ink-muted rtl:-scale-x-100"),
              ),
          ),
        action,
      ),
      body,
    );
}

export function emptyRow<M>(h: Html.H<M>, text: string) {
  return h.p.class(`${sectionBody} px-4 py-3.5 text-ink-muted`).children(text);
}
