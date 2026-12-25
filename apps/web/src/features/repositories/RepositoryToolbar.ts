import { Schema } from "effect";
import { Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand, HtmlSubscription } from "effect/ui/html";
import { Archive, ClipboardList, Search } from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { Icon } from "#/ui/Icon.ts";
import { Menu } from "#/ui/Menu.ts";
import { SearchBox } from "#/ui/SearchBox.ts";

import { filterChoices } from "./filterChoices.ts";
import { FleetActions } from "./FleetActions.ts";
import { Filter, GridOptions } from "./gridLayout.ts";
import { repositoryMatches } from "./repositoryFilter.ts";
import { ViewControls } from "./ViewControls.ts";

const search = Html.ref("Repository search", "input");
export const summaryButtonId = "repository-summary";

export const ToolbarEvents = {
  Searched: { query: Schema.String },
  Filtered: { filter: Filter },
  OpenedSummary: {},
};

const Events = UiSchema.TaggedEnum(ToolbarEvents);

const Message = UiSchema.TaggedEnum({
  ...ToolbarEvents,
  Cleared: {},
  RequestedSearch: {},
  ChangedWidth: {},
  ChangedSearchMenu: { open: Schema.Boolean },
});

export const RepositoryToolbar = Html.component({
  name: "RepositoryToolbar",
  props: Schema.Struct({
    ...GridOptions.fields,
    archived: Schema.Int,
    covered: Schema.Boolean,
    compact: Schema.Boolean,
  }),
  model: Schema.Struct({ open: Schema.Boolean }),
  message: Message,
  events: Events,
}).make({
  init: () => ({ open: false }),
  onPropsChange: ({ compact }, previous) =>
    compact === previous.compact ? undefined : Message.ChangedWidth(),
  update: {
    ChangedWidth: ($) => $.evolve({ open: false }),
    ChangedSearchMenu: ($, { open }) => $.evolve({ open }),
    Searched: ($, { query }) => $.emit(Events.Searched({ query })),
    Filtered: ($, { filter }) => $.emit(Events.Filtered({ filter })),
    OpenedSummary: ($) => $.emit(Events.OpenedSummary()),
    Cleared: ($) =>
      $.emit(Events.Searched({ query: "" })).run(HtmlCommand.focus(search, () => Component.noop)),
    RequestedSearch: ($) =>
      $.evolve({ open: $.props.compact })
        .run(HtmlCommand.focus(search, () => Component.noop))
        .run(HtmlCommand.select(search, () => Component.noop)),
  },
  subscriptions: ({ props }) => [
    !props.covered &&
      HtmlSubscription.shortcuts([{ key: "/", message: Message.RequestedSearch() }]),
  ],
  view: (h, { open }) => {
    const { fleet, filter, query, layout, live, archived, compact } = h.props;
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
      filterChoices(h, {
        filter,
        count: (value) =>
          repositories.filter((repository) =>
            repositoryMatches({ repository, filter: value, query }),
          ).length,
        onChoose: (value) => Message.Filtered({ filter: value }),
      }),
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
      .class("@container flex max-w-repositories flex-wrap items-center gap-2 max-sm:gap-1")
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
              content: [h.div.class("grid gap-2 p-1 max-xs:grid-cols-1").children(controls)],
            })
          : controls,
        h.button
          .key("summary")
          .attrs({ type: "button", id: summaryButtonId })
          .on("click", Message.OpenedSummary())
          .class(
            "inline-flex min-h-9 items-center gap-2 rounded-md border border-line bg-surface px-3 text-sm font-medium hover:bg-surface-raised lg:hidden",
          )
          .children(Icon(h, ClipboardList, "size-4 text-ink-muted"), "Summary"),
        h.div
          .class("ms-auto flex flex-wrap items-center gap-2 @max-[26rem]:gap-1")
          .children(
            ViewControls(h, { key: "views", props: { repositories, layout } }),
            FleetActions(h, { key: "fleet", props: { fleet, machine: null, live } }),
          ),
      );
  },
});
