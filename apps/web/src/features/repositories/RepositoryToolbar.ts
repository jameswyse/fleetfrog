import { Schema } from "effect";
import { Component, UiSchema, type View } from "effect/ui";
import { Html, HtmlCommand, HtmlSubscription } from "effect/ui/html";
import { Archive, ClipboardList, GitBranch, MessagesSquare } from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { Icon } from "#/ui/Icon.ts";
import { plural } from "#/ui/plural.ts";
import { GridColumns } from "@fleetfrog/protocol/domain/preferences";

import { FilterBar } from "../overview/filters/FilterBar.ts";
import { singleFilter } from "../overview/filters/pageFilters.ts";
import { LayoutButtons } from "../overview/LayoutButtons.ts";
import { toolClass } from "../overview/overviewMenus.ts";
import { overviewSearch } from "../overview/overviewSearch.ts";
import { FleetActions } from "./FleetActions.ts";
import { GridFilter, GridOptions } from "./gridLayout.ts";
import { repositoryMatches } from "./repositoryFilter.ts";
import { repositoryViews } from "./repositoryViews.ts";
import { GridViewEvents, ViewControls } from "./ViewControls.ts";

export const repositorySearch = Html.ref("Repository search", "input");
export const summaryButtonId = "repository-summary";

export const ToolbarEvents = {
  Searched: { query: Schema.String },
  Filtered: { filter: GridFilter },
  ToggledSummary: {},
  ...GridViewEvents,
};

const Events = UiSchema.TaggedEnum(ToolbarEvents);

const Message = UiSchema.TaggedEnum({
  ...ToolbarEvents,
  Cleared: {},
  RequestedSearch: {},
});

export const repositoryStates = [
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

const gridStates = [...repositoryStates, { value: "hidden", label: "Hidden" }] as const;

export function repositoryBar<M, R, State extends string>(
  h: Html.H<M>,
  options: {
    readonly query: string;
    readonly states: ReadonlyArray<{ readonly value: State; readonly label: string }>;
    readonly filter: State | "all";
    readonly count: (value: State | "all") => number;
    readonly shown: boolean;
    readonly inlineStates: boolean;
    readonly shortcut: boolean;
    readonly onFilter: (filter: State | "all") => M;
    readonly onSearch: (query: string) => M;
    readonly onClearSearch: M;
    readonly actions: View.Children<M, R>;
    readonly navigation?: View.Content<M, R>;
  },
) {
  const {
    states,
    filter,
    query,
    count,
    shown,
    shortcut,
    onFilter,
    onSearch,
    onClearSearch,
    actions,
  } = options;

  return FilterBar(h, {
    key: "filters",
    ...(options.navigation && { navigation: options.navigation }),
    shown,
    status: {
      text: plural(count(filter), "repo"),
      hint: null,
      note: null,
      searching: false,
    },
    filters: [
      singleFilter<M, State | "all">({
        id: "state",
        options: [
          ...(options.inlineStates
            ? []
            : [{ value: "all" as const, label: "All", count: count("all"), isDefault: true }]),
          ...states.map((state) => ({ ...state, count: count(state.value) })),
        ],
        active: filter === "all" ? undefined : filter,
        label: (value) => states.find((state) => state.value === value)?.label ?? value,
        ...(options.inlineStates && { shortcuts: { allCount: count("all") } }),
        onChange: (next) => onFilter(next ?? "all"),
      }),
    ],
    onClear: onFilter("all"),
    search: overviewSearch(h, {
      inputRef: repositorySearch,
      shortcut,
      label: "Search repositories",
      value: query,
      onSearch,
      onClear: onClearSearch,
    }),
    actions,
  });
}

export const RepositoryToolbar = Html.component({
  name: "RepositoryToolbar",
  props: Schema.Struct({
    ...GridOptions.fields,
    columns: GridColumns,
    archived: Schema.Int,
    admin: Schema.Boolean,
    covered: Schema.Boolean,
    summaryOpen: Schema.optionalKey(Schema.Boolean),
    sessions: Schema.optionalKey(Schema.Boolean),
  }),
  model: Schema.Null,
  message: Message,
  events: Events,
}).make({
  init: () => null,
  update: {
    Searched: ($, { query }) => $.emit(Events.Searched({ query })),
    Filtered: ($, { filter }) => $.emit(Events.Filtered({ filter })),
    Previewed: ($, event) => $.emit(event),
    Applied: ($, event) => $.emit(event),
    ToggledSummary: ($) => $.emit(Events.ToggledSummary()),
    Cleared: ($) =>
      $.emit(Events.Searched({ query: "" })).run(
        HtmlCommand.focus(repositorySearch, () => Component.noop),
      ),
    RequestedSearch: ($) =>
      $.run(HtmlCommand.focus(repositorySearch, () => Component.noop)).run(
        HtmlCommand.select(repositorySearch, () => Component.noop),
      ),
  },
  subscriptions: ({ props }) => [
    !props.covered &&
      HtmlSubscription.shortcuts([{ key: "/", message: Message.RequestedSearch() }]),
  ],
  view: (h) => {
    const { fleet, filter, query, layout, live, archived, covered, summaryOpen } = h.props;
    const { repositories } = fleet;

    const hidden = new Set(layout.hidden);

    const count = (value: typeof GridFilter.Type) =>
      repositories.filter((repository) =>
        repositoryMatches({ repository, filter: value, query, hidden }),
      ).length;

    return h.div.class("@container min-[80rem]:[--filter-search-min:7rem]").children(
      repositoryBar(h, {
        states: gridStates,
        inlineStates: true,
        filter,
        query,
        count,
        shown: !covered,
        shortcut: true,
        navigation: repositoryViews(h, "grid", { admin: h.props.admin }),
        onFilter: (value) => Message.Filtered({ filter: value }),
        onSearch: (value) => Message.Searched({ query: value }),
        onClearSearch: Message.Cleared(),
        actions: [
          h.div
            .key("actions")
            .class("contents")
            .children(
              h.props.sessions !== undefined &&
                LayoutButtons(h, {
                  label: "Show in cells",
                  choices: [
                    { value: "git", label: "Git", icon: GitBranch },
                    { value: "sessions", label: "Sessions", icon: MessagesSquare },
                  ],
                  value: h.props.sessions ? "sessions" : "git",
                  onChange: (value) =>
                    Message.Applied({ sessions: value === "sessions", columns: h.props.columns }),
                }),
              ViewControls(h, {
                key: "views",
                props: {
                  repositories,
                  machines: fleet.machines,
                  columns: h.props.columns,
                  layout,
                  archived,
                  ...(h.props.sessions !== undefined && { sessions: h.props.sessions }),
                },
                onEmit: {
                  Previewed: Message.Previewed,
                  Applied: Message.Applied,
                  Closed: () => undefined,
                },
              }),
              archived > 0 &&
                h.a
                  .key("archive")
                  .attrs({ href: AppRoute.Archive.href(), title: "Archived" })
                  .class(
                    toolClass(false) +
                      " px-2.5 @max-[44rem]:hidden min-[80rem]:@max-[52rem]:hidden",
                  )
                  .children(
                    Icon(h, Archive),
                    h.span.class("sr-only").children("Archived"),
                    h.span.class("tabular-nums").children(String(archived)),
                  ),
              h.button
                .key("summary")
                .attrs({
                  type: "button",
                  id: summaryButtonId,
                  title:
                    summaryOpen === undefined
                      ? "Summary"
                      : summaryOpen
                        ? "Hide summary"
                        : "Show summary",
                  "aria-expanded":
                    summaryOpen === undefined ? undefined : summaryOpen ? "true" : "false",
                })
                .on("click", Message.ToggledSummary())
                .class(toolClass(Boolean(summaryOpen)), summaryOpen === undefined && "lg:hidden")
                .children(Icon(h, ClipboardList), h.span.class("sr-only").children("Summary")),
              FleetActions(h, { key: "fleet", props: { fleet, machine: null, live } }),
            ),
        ],
      }),
    );
  },
});
