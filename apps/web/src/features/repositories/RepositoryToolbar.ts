import { Schema } from "effect";
import { Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand, HtmlSubscription } from "effect/ui/html";
import { Search, X } from "lucide";

import { Icon } from "#/ui/Icon.ts";

import { repositoryMatches } from "../projects/checkoutSummary.ts";
import { FleetActions } from "./FleetActions.ts";
import { Filter, GridOptions } from "./gridLayout.ts";
import { ViewControls } from "./ViewControls.ts";

import type { RepositoryFilter } from "../projects/checkoutSummary.ts";

const filters: ReadonlyArray<{
  readonly value: RepositoryFilter;
  readonly label: string;
  readonly symbol: { readonly text: string; readonly className: string } | null;
}> = [
  { value: "all", label: "All", symbol: null },
  { value: "changes", label: "Has changes", symbol: { text: "●", className: "text-changes" } },
  { value: "out-of-sync", label: "Out of sync", symbol: { text: "↑↓", className: "text-sync" } },
];

const search = Html.ref("Repository search", "input");

export const ToolbarEvents = {
  Searched: { query: Schema.String },
  Filtered: { filter: Filter },
};

const Events = UiSchema.TaggedEnum(ToolbarEvents);
const Message = UiSchema.TaggedEnum({ ...ToolbarEvents, Cleared: {}, RequestedSearch: {} });

export const RepositoryToolbar = Html.component({
  name: "RepositoryToolbar",
  props: Schema.Struct({ ...GridOptions.fields, covered: Schema.Boolean }),
  model: Schema.Null,
  message: Message,
  events: Events,
}).make({
  init: () => null,
  update: {
    Searched: ($, { query }) => $.emit(Events.Searched({ query })),
    Filtered: ($, { filter }) => $.emit(Events.Filtered({ filter })),
    Cleared: ($) =>
      $.emit(Events.Searched({ query: "" })).run(HtmlCommand.focus(search, () => Component.noop)),
    RequestedSearch: ($) =>
      $.run(HtmlCommand.focus(search, () => Component.noop)).run(
        HtmlCommand.select(search, () => Component.noop),
      ),
  },
  subscriptions: ({ props }) => [
    !props.covered &&
      HtmlSubscription.shortcuts([{ key: "/", message: Message.RequestedSearch() }]),
  ],
  view: (h) => {
    const { fleet, filter, query, layout, live } = h.props;
    const { repositories } = fleet;

    return h.div.class("flex max-w-projects flex-wrap items-center gap-x-3 gap-y-2").children(
      h.div.class("relative").children(
        Icon(
          h,
          Search,
          "pointer-events-none absolute start-2.5 top-1/2 -translate-y-1/2 text-ink-muted",
        ),
        h.input
          .ref(search)
          .attrs({
            type: "search",
            "aria-label": "Search repositories",
            "aria-keyshortcuts": "/",
            placeholder: "Search",
          })
          .value(query)
          .on("input", ({ value }) => Message.Searched({ query: value }))
          .class(
            "peer min-h-9 w-56 rounded-md border border-line bg-surface ps-8 pe-9 [&::-webkit-search-cancel-button]:appearance-none",
          ),
        h.button
          .attrs({ type: "button", "aria-label": "Clear the search" })
          .on("click", Message.Cleared())
          .class(
            "absolute end-1.5 top-1/2 grid size-6 -translate-y-1/2 place-items-center rounded text-ink-muted peer-placeholder-shown:hidden hover:bg-surface-raised hover:text-ink",
          )
          .children(Icon(h, X)),
        h.kbd
          .attr("aria-hidden", "true")
          .class(
            "pointer-events-none absolute end-2 top-1/2 hidden min-w-5 -translate-y-1/2 rounded border border-line bg-surface-raised px-1 text-center font-mono text-xs leading-5 text-ink-muted peer-[:placeholder-shown:not(:focus)]:block",
          )
          .children("/"),
      ),
      h.fieldset.class("flex rounded-md border border-line bg-surface p-0.5").children(
        h.legend.class("sr-only").children("Show"),
        filters.map(({ value, label, symbol }) =>
          h.label
            .key(value)
            .attr("title", label)
            .class(
              "flex cursor-pointer items-baseline gap-1.5 rounded px-2.5 py-1.5 text-sm text-ink-muted hover:text-ink has-checked:bg-accent-soft has-checked:text-ink has-checked:ring-1 has-checked:ring-accent/60 has-checked:ring-inset has-focus-visible:outline-2 has-focus-visible:outline-accent",
            )
            .children(
              h.input
                .attrs({ type: "radio", name: "filter", value })
                .checked(filter === value)
                .on("change", Message.Filtered({ filter: value }))
                .class("sr-only"),
              symbol === null
                ? label
                : [
                    h.span
                      .attr("aria-hidden", "true")
                      .class(symbol.className)
                      .children(symbol.text),
                    h.span.class("sr-only").children(label + ","),
                  ],
              h.span
                .class("tabular-nums")
                .children(
                  String(
                    repositories.filter((repository) =>
                      repositoryMatches({ repository, filter: value, query }),
                    ).length,
                  ),
                ),
            ),
        ),
      ),
      h.div
        .class("ms-auto flex flex-wrap items-center gap-2")
        .children(
          ViewControls(h, { key: "views", props: { repositories, layout } }),
          FleetActions(h, { key: "fleet", props: { fleet, machine: null, live } }),
        ),
    );
  },
});
