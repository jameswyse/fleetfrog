import { plural } from "#/ui/plural.ts";

import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";

const initial = 5;

export function ComparisonTable<M>(
  h: Html.H<M>,
  model: {
    title: string;
    description?: string;
    item: string;
    columns: readonly string[];
    count: number;
    items: (from: number, to: number) => View.Children<M, never>;
    sort?: readonly { label: string; active: boolean; message: M }[];
    all: boolean;
    onToggle: M;
    empty: string;
    note: string;
  },
) {
  const { title, item, columns, count, items, sort, all } = model;
  const wide = columns.length > 4;

  return h.section
    .key(title)
    .class("min-w-0 rounded-xl border border-line bg-surface @container")
    .children(
      h.div.class("flex min-h-14 flex-wrap items-center justify-between gap-1 px-4 py-2").children(
        h.div.children(
          h.h2.class("text-base font-semibold").children(title),
          model.description && h.p.class("text-xs text-ink-muted").children(model.description),
        ),
        sort &&
          count > 1 &&
          h.div
            .attrs({ role: "group", "aria-label": "Sort " + title.toLowerCase() + " by" })
            .class("-me-2 flex flex-wrap text-ink-muted")
            .children(
              sort.map(({ label, active, message }) =>
                h.button
                  .key(label)
                  .attrs({ type: "button", "aria-pressed": active ? "true" : "false" })
                  .class(
                    "min-h-9 px-2 text-sm hover:underline aria-pressed:font-medium aria-pressed:text-accent-text",
                  )
                  .on("click", message)
                  .children(label, active && " ↓"),
              ),
            ),
      ),
      count === 0
        ? h.p.class("px-4 pb-4 text-ink-muted").children(model.empty)
        : [
            h.div
              .class(
                wide
                  ? "grid tabular-nums @min-[52rem]:grid-cols-[minmax(8rem,1fr)_repeat(6,auto)] @min-[52rem]:gap-x-5"
                  : "grid tabular-nums sm:grid-cols-[minmax(7rem,1fr)_auto_auto_auto_auto] sm:gap-x-5",
              )
              .children(
                h.div
                  .attr("aria-hidden", "true")
                  .class(
                    "col-span-full grid grid-cols-subgrid gap-x-5 border-t border-line bg-surface-raised px-4 py-2 text-end text-xs text-ink-muted " +
                      (wide ? "@max-[52rem]:hidden" : "max-sm:hidden"),
                  )
                  .children(
                    h.span.class("text-start").children(item),
                    columns.map((text) => h.span.key(text).children(text)),
                  ),
                h.ul.class("col-span-full grid grid-cols-subgrid sm:gap-x-5").children(
                  items(0, initial),
                  count > initial &&
                    h.li
                      .key("show")
                      .class("col-span-full border-t border-line")
                      .children(
                        h.button
                          .attrs({ type: "button", "aria-expanded": all ? "true" : "false" })
                          .on("click", model.onToggle)
                          .class("min-h-10 px-4 font-medium text-accent-text hover:underline")
                          .children(
                            all ? "Show fewer" : "Show all " + plural(count, item.toLowerCase()),
                          ),
                      ),
                  all && items(initial, count),
                ),
              ),
            h.p.class("border-t border-line p-4 text-xs text-ink-muted").children(model.note),
          ],
    );
}
