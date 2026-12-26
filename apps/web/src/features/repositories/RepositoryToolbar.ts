import { Schema } from "effect";
import { Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand, HtmlSubscription } from "effect/ui/html";
import { Archive, ClipboardList } from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { Icon } from "#/ui/Icon.ts";
import { plural } from "#/ui/plural.ts";

import { FilterBar } from "../overview/filters/FilterBar.ts";
import { singleFilter } from "../overview/filters/pageFilters.ts";
import { toolClass } from "../overview/overviewMenus.ts";
import { overviewSearch } from "../overview/overviewSearch.ts";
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
});

const states = [
  {
    value: "changes",
    label: "Has changes",
    symbol: { text: "●", className: "text-changes" },
  },
  {
    value: "out-of-sync",
    label: "Out of sync",
    symbol: { text: "↑↓", className: "text-sync" },
  },
] as const;

export const RepositoryToolbar = Html.component({
  name: "RepositoryToolbar",
  props: Schema.Struct({
    ...GridOptions.fields,
    archived: Schema.Int,
    covered: Schema.Boolean,
  }),
  model: Schema.Null,
  message: Message,
  events: Events,
}).make({
  init: () => null,
  update: {
    Searched: ($, { query }) => $.emit(Events.Searched({ query })),
    Filtered: ($, { filter }) => $.emit(Events.Filtered({ filter })),
    OpenedSummary: ($) => $.emit(Events.OpenedSummary()),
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
    const { fleet, filter, query, layout, live, archived, covered } = h.props;
    const { repositories } = fleet;

    const count = (value: typeof Filter.Type) =>
      repositories.filter((repository) => repositoryMatches({ repository, filter: value, query }))
        .length;

    return h.div.class("@container max-w-repositories").children(
      FilterBar(h, {
        key: "filters",
        shown: !covered,
        status: {
          text: plural(count(filter), "repo"),
          hint: null,
          note: null,
          searching: false,
        },
        filters: [
          singleFilter({
            id: "state",
            options: states.map((state) => ({ ...state, count: count(state.value) })),
            active: filter === "all" ? undefined : filter,
            label: (value) => states.find((state) => state.value === value)?.label ?? value,
            shortcuts: { allCount: count("all") },
            onChange: (next) => Message.Filtered({ filter: next ?? "all" }),
          }),
        ],
        onClear: Message.Filtered({ filter: "all" }),
        search: overviewSearch(h, {
          inputRef: search,
          label: "Search repositories",
          value: query,
          onSearch: (value) => Message.Searched({ query: value }),
          onClear: Message.Cleared(),
        }),
        actions: [
          h.div
            .key("actions")
            .class("contents")
            .children(
              ViewControls(h, { key: "views", props: { repositories, layout, archived } }),
              archived > 0 &&
                h.a
                  .key("archive")
                  .attrs({ href: AppRoute.Archive.href(), title: "Archived" })
                  .class(toolClass(false) + " px-2.5 @max-[44rem]:hidden")
                  .children(
                    Icon(h, Archive),
                    h.span.class("sr-only").children("Archived"),
                    h.span.class("tabular-nums").children(String(archived)),
                  ),
              h.button
                .key("summary")
                .attrs({ type: "button", id: summaryButtonId, title: "Summary" })
                .on("click", Message.OpenedSummary())
                .class(toolClass(false) + " lg:hidden")
                .children(Icon(h, ClipboardList), h.span.class("sr-only").children("Summary")),
              FleetActions(h, { key: "fleet", props: { fleet, machine: null, live } }),
            ),
        ],
      }),
    );
  },
});
