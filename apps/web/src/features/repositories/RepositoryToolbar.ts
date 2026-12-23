import { Schema } from "effect";
import { Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand, HtmlSubscription } from "effect/ui/html";
import { Archive, Search } from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { Icon } from "#/ui/Icon.ts";
import { Menu } from "#/ui/Menu.ts";
import { SearchBox } from "#/ui/SearchBox.ts";

import { repositoryMatches } from "./checkoutSummary.ts";
import { FleetActions } from "./FleetActions.ts";
import { Filter, GridMode, GridOptions } from "./gridLayout.ts";
import { ViewControls } from "./ViewControls.ts";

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

const search = Html.ref("Repository search", "input");

export const ToolbarEvents = {
  ChoseMode: { mode: GridMode },
  Searched: { query: Schema.String },
  Filtered: { filter: Filter },
};

const Events = UiSchema.TaggedEnum(ToolbarEvents);

const Message = UiSchema.TaggedEnum({
  ...ToolbarEvents,
  Cleared: {},
  RequestedSearch: {},
  ChangedWidth: { compact: Schema.Boolean },
  ChangedSearchMenu: { open: Schema.Boolean },
});

export const RepositoryToolbar = Html.component({
  name: "RepositoryToolbar",
  props: Schema.Struct({ ...GridOptions.fields, archived: Schema.Int, covered: Schema.Boolean }),
  model: Schema.Struct({ compact: Schema.Boolean, open: Schema.Boolean }),
  message: Message,
  events: Events,
}).make({
  init: () => ({ compact: false, open: false }),
  update: {
    ChangedWidth: ($, { compact }) => $.evolve({ compact, open: false }),
    ChangedSearchMenu: ($, { open }) => $.evolve({ open }),
    ChoseMode: ($, { mode }) => $.emit(Events.ChoseMode({ mode })),
    Searched: ($, { query }) => $.emit(Events.Searched({ query })),
    Filtered: ($, { filter }) => $.emit(Events.Filtered({ filter })),
    Cleared: ($) =>
      $.emit(Events.Searched({ query: "" })).run(HtmlCommand.focus(search, () => Component.noop)),
    RequestedSearch: ($) =>
      $.evolve({ open: $.model.compact })
        .run(HtmlCommand.focus(search, () => Component.noop))
        .run(HtmlCommand.select(search, () => Component.noop)),
  },
  subscriptions: ({ props }) => [
    HtmlSubscription.onMediaQuery("(width < 46rem) or (64rem <= width < 76rem)", (compact) =>
      Message.ChangedWidth({ compact }),
    ),
    !props.covered &&
      HtmlSubscription.shortcuts([{ key: "/", message: Message.RequestedSearch() }]),
  ],
  view: (h, { compact, open }) => {
    const { fleet, filter, query, layout, live, history, archived } = h.props;
    const { repositories } = fleet;

    const filtered = query !== "" || filter !== "all";

    const controls = [
      SearchBox(h, {
        inputRef: search,
        label: "Search repositories",
        placeholder: "Search",
        value: query,
        className: compact ? "w-full" : "min-w-32 flex-1 max-w-56",
        onSearch: (value) => Message.Searched({ query: value }),
        onClear: Message.Cleared(),
      }),
      h.fieldset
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
      archived > 0 &&
        h.a
          .key("archive")
          .attrs({ href: AppRoute.Archive.href(), title: "Archived" })
          .class(
            "inline-flex min-h-9 items-center gap-1.5 rounded-md border border-line bg-surface px-2.5 text-sm text-ink-muted hover:bg-surface-raised hover:text-ink",
          )
          .children(
            Icon(h, Archive, "size-4"),
            h.span.class(compact ? "" : "sr-only").children("Archived"),
            h.span.class("tabular-nums").children(String(archived)),
          ),
    ];

    return h.div
      .class(
        "@container flex max-w-repositories flex-wrap items-center gap-2 max-sm:gap-1 max-sm:-mx-2",
      )
      .children(
        compact
          ? Menu(h, {
              key: "search",
              label: filtered ? "Search and filters, filters active" : "Search and filters",
              open,
              align: "start",
              onOpenChange: (next) => Message.ChangedSearchMenu({ open: next }),
              triggerClass:
                "inline-flex size-9 items-center justify-center rounded-md border border-line " +
                (filtered ? "bg-accent text-accent-ink" : "bg-surface hover:bg-surface-raised"),
              trigger: [Icon(h, Search, "size-4")],
              content: [h.div.class("grid gap-2 p-1").children(controls)],
            })
          : controls,
        history &&
          h.fieldset.class("flex rounded-md border border-line bg-surface p-0.5").children(
            h.legend.class("sr-only").children("Repository cells"),
            GridMode.literals.map((mode) =>
              h.label
                .key(mode)
                .class(
                  "cursor-pointer rounded px-2.5 @max-[26rem]:px-1 @max-[21rem]:text-xs py-1.5 text-sm font-medium text-ink-muted hover:text-ink has-checked:bg-accent has-checked:text-accent-ink has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-accent",
                )
                .children(
                  h.input
                    .attrs({ type: "radio", name: "mode", value: mode })
                    .checked(history.mode === mode)
                    .on("change", Message.ChoseMode({ mode }))
                    .class("sr-only"),
                  { git: "Git", activity: "Activity", usage: "Usage" }[mode],
                ),
            ),
          ),
        h.div.class("ms-auto flex flex-wrap items-center gap-2 @max-[26rem]:gap-1").children(
          ViewControls(h, {
            key: "views",
            props: { repositories, layout, ...(history && { mode: history.mode }) },
          }),
          FleetActions(h, { key: "fleet", props: { fleet, machine: null, live } }),
        ),
      );
  },
});
