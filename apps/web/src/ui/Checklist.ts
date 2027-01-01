import { Search } from "lucide";

import { Icon } from "./Icon.ts";

import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";

const manyItems = 8;

export function Checklist<M>(
  h: Html.H<M>,
  options: {
    readonly fill?: boolean;
    readonly searchLabel: string;
    readonly search: string;
    readonly onSearch: (search: string) => M;
    readonly total: number;
    readonly items: ReadonlyArray<{
      readonly key: string;
      readonly checked: boolean;
      readonly disabled: boolean;
      readonly onCheck: (checked: boolean) => M;
      readonly content: View.Children<M, never>;
    }>;
    readonly emptyText: string;
  },
) {
  const { searchLabel, search, onSearch, total, items, emptyText } = options;

  return h.div
    .class(
      "overflow-hidden rounded-md border border-line bg-surface",
      options.fill && "flex min-h-0 flex-1 flex-col",
    )
    .children(
      (total > manyItems || search !== "") &&
        h.div.class("relative shrink-0 border-b border-line").children(
          Icon(
            h,
            Search,
            "pointer-events-none absolute start-3 top-1/2 -translate-y-1/2 text-ink-muted",
          ),
          h.input
            .attrs({ type: "search", "aria-label": searchLabel, placeholder: searchLabel })
            .value(search)
            .on("input", ({ value }) => onSearch(value))
            .on(
              "keydown",
              ({ key, composing }) =>
                key === "Enter" && !composing ? onSearch(search) : undefined,
              { preventDefault: true },
            )
            .class("min-h-10 w-full bg-canvas ps-9 pe-3 text-sm focus-visible:-outline-offset-2"),
        ),
      h.ul
        .class(
          "divide-y divide-line overflow-auto overscroll-contain",
          !options.fill && "max-h-[min(44dvh,21.5rem)]",
        )
        .children(
          items.map(({ key, checked, disabled, onCheck, content }) =>
            h.li.key(key).children(
              h.label
                .class(
                  "flex min-h-11 cursor-pointer items-center gap-3 px-3 py-2 has-checked:bg-accent-soft hover:bg-surface-raised",
                )
                .children(
                  h.input
                    .attr("type", "checkbox")
                    .disabled(disabled)
                    .checked(checked)
                    .on("change", (change) => onCheck(change.checked))
                    .class("size-4 shrink-0 accent-accent"),
                  content,
                ),
            ),
          ),
        ),
      h.p
        .attr("role", "status")
        .class("p-3 text-ink-muted empty:sr-only empty:p-0")
        .children(items.length === 0 && emptyText),
    );
}
