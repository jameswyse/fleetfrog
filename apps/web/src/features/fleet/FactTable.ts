import { titleHeading, unclippedBody } from "#/ui/sectionBand.ts";

import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";

export type Fact<M, R = never> = readonly [string, View.Children<M, R>[number]];

export function FactTable<M, R = never>(
  h: Html.H<M>,
  title: string,
  facts: ReadonlyArray<Fact<M, R>>,
  link?: View.Content<M> | false,
) {
  return h.section
    .key(title)
    .class("min-w-0")
    .children(
      h.div
        .class(titleHeading)
        .children(h.h3.class("text-base font-semibold").children(title), link),
      h.dl
        .class(`${unclippedBody} divide-y divide-line`)
        .children(
          facts.map(
            ([term, value]) =>
              value &&
              h.div
                .key(term)
                .class("flex min-h-11 items-center justify-between gap-5 px-4 py-2 max-xs:block")
                .children(
                  h.dt.class("shrink-0 text-ink-muted").children(term),
                  h.dd.class("min-w-0 text-end max-xs:text-start").children(value),
                ),
          ),
        ),
    );
}
