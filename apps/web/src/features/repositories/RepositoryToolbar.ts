import { Schema } from "effect";
import { UiSchema, type View } from "effect/ui";
import { Html } from "effect/ui/html";
import { ClipboardList, GitBranch, MessagesSquare } from "lucide";

import { Icon } from "#/ui/Icon.ts";
import { plural } from "#/ui/plural.ts";
import { GridColumns } from "@fleetfrog/protocol/domain/preferences";

import { FilterBar } from "../overview/filters/FilterBar.ts";
import { singleFilter } from "../overview/filters/pageFilters.ts";
import { LayoutButtons } from "../overview/LayoutButtons.ts";
import { toolClass } from "../overview/overviewMenus.ts";
import { overviewSearch, toolbarSearch } from "../overview/overviewSearch.ts";
import { FleetActions } from "./FleetActions.ts";
import { GridFilter, GridOptions } from "./gridLayout.ts";
import { repositoryMatches } from "./repositoryFilter.ts";
import { filledShelves } from "./shelf/shelves.ts";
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

  const search = { label: "Search repositories", value: query, onSearch, onClear: onClearSearch };

  return FilterBar(h, {
    key: "filters",
    toolbar: shortcut,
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
    search: shortcut
      ? toolbarSearch(h, { ...search, shown })
      : overviewSearch(h, { ...search, shortcut, inputRef: repositorySearch }),
    actions,
  });
}

export const RepositoryToolbar = Html.component({
  name: "RepositoryToolbar",
  props: Schema.Struct({
    ...GridOptions.fields,
    columns: GridColumns,
    archived: Schema.Int,
    trashed: Schema.Int,
    covered: Schema.Boolean,
    summaryOpen: Schema.optionalKey(Schema.Boolean),
    sessions: Schema.optionalKey(Schema.Boolean),
  }),
  model: Schema.Null,
  message: Events,
  events: Events,
}).make({
  init: () => null,
  update: {
    Searched: ($, { query }) => $.emit(Events.Searched({ query })),
    Filtered: ($, { filter }) => $.emit(Events.Filtered({ filter })),
    Previewed: ($, event) => $.emit(event),
    Applied: ($, event) => $.emit(event),
    ToggledSummary: ($) => $.emit(Events.ToggledSummary()),
  },
  view: (h) => {
    const { fleet, filter, query, layout, live, archived, trashed, covered, summaryOpen } = h.props;
    const { repositories } = fleet;

    const hidden = new Set(layout.hidden);

    const count = (value: typeof GridFilter.Type) =>
      repositories.filter((repository) =>
        repositoryMatches({ repository, filter: value, query, hidden }),
      ).length;

    return h.div.class("@container").children(
      repositoryBar(h, {
        states: gridStates,
        inlineStates: true,
        filter,
        query,
        count,
        shown: !covered,
        shortcut: true,
        onFilter: (value) => Events.Filtered({ filter: value }),
        onSearch: (value) => Events.Searched({ query: value }),
        onClearSearch: Events.Searched({ query: "" }),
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
                    Events.Applied({ sessions: value === "sessions", columns: h.props.columns }),
                }),
              ViewControls(h, {
                key: "views",
                props: {
                  repositories,
                  machines: fleet.machines,
                  columns: h.props.columns,
                  layout,
                  archived,
                  trashed,
                  ...(h.props.sessions !== undefined && { sessions: h.props.sessions }),
                },
                onEmit: {
                  Previewed: Events.Previewed,
                  Applied: Events.Applied,
                  Closed: () => undefined,
                },
              }),
              filledShelves({ archived, trashed }).map(({ name, href, icon, count: held }) =>
                h.a
                  .key(name)
                  .attrs({ href, title: name })
                  .class(
                    toolClass(false) +
                      " px-2.5 @max-[44rem]:hidden min-[80rem]:@max-[52rem]:hidden",
                  )
                  .children(
                    Icon(h, icon),
                    h.span.class("sr-only").children(name),
                    h.span.class("tabular-nums").children(String(held)),
                  ),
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
                .on("click", Events.ToggledSummary())
                .class(toolClass(Boolean(summaryOpen)), summaryOpen === undefined && "lg:hidden")
                .children(Icon(h, ClipboardList), h.span.class("sr-only").children("Summary")),
              FleetActions(h, { key: "fleet", props: { fleet, machine: null, live } }),
            ),
        ],
      }),
    );
  },
});
