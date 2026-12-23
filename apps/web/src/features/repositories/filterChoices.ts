import type { Html } from "effect/ui/html";

import type { RepositoryFilter } from "./checkoutSummary.ts";

const filters: ReadonlyArray<{
  readonly value: RepositoryFilter;
  readonly label: string;
  readonly symbol: { readonly text: string; readonly className: string } | null;
}> = [
  { value: "all", label: "All", symbol: null },
  { value: "changes", label: "Has changes", symbol: { text: "●", className: "text-changes" } },
  { value: "out-of-sync", label: "Out of sync", symbol: { text: "↑↓", className: "text-sync" } },
];

export function filterChoices<M>(
  h: Html.H<M>,
  options: {
    readonly filter: RepositoryFilter;
    readonly count: (filter: RepositoryFilter) => number;
    readonly labelClass: string;
    readonly onChoose: (filter: RepositoryFilter) => M;
  },
) {
  const { filter, count, labelClass, onChoose } = options;

  return h.fieldset
    .class("flex justify-between rounded-md border border-line bg-surface p-0.5")
    .children(
      h.legend.class("sr-only").children("Show"),
      filters.map(({ value, label, symbol }) =>
        h.label
          .key(value)
          .attr("title", label)
          .class(
            "flex cursor-pointer items-baseline gap-1.5 rounded px-2.5 @max-[26rem]:px-1.5 py-1.5 text-sm text-ink-muted hover:text-ink has-checked:bg-accent-soft has-checked:text-ink has-checked:ring-1 has-checked:ring-accent/60 has-checked:ring-inset has-focus-visible:outline-2 has-focus-visible:outline-accent",
          )
          .children(
            h.input
              .attrs({ type: "radio", name: "filter", value })
              .checked(filter === value)
              .on("change", onChoose(value))
              .class("sr-only"),
            symbol === null
              ? label
              : [
                  h.span.attr("aria-hidden", "true").class(symbol.className).children(symbol.text),
                  h.span.class(labelClass).children(label),
                  h.span.class("sr-only").children(","),
                ],
            h.span.class("tabular-nums").children(String(count(value))),
          ),
      ),
    );
}
