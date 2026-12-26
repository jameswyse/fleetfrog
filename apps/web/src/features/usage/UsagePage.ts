import { Equal, Predicate, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { ToastProvider } from "effect/ui/kit";
import { ChartNoAxesColumn } from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { currentFleet, fleetQuery, repositoryQuery } from "#/rpc/fleetQuery.ts";
import { keepLoaded, loadedValue } from "#/rpc/keepLoaded.ts";
import { Button } from "#/ui/Button.ts";
import { clearsAppHeader } from "#/ui/clearsAppHeader.ts";
import { Icon } from "#/ui/Icon.ts";
import { pageLoadingMark, PanelLoading } from "#/ui/Loading.ts";
import { RefreshNotice } from "#/ui/RefreshNotice.ts";
import { SaveState } from "#/ui/SaveState.ts";
import { HistoryTool } from "@fleetfrog/protocol/domain/history";
import { machinesWith } from "@fleetfrog/protocol/domain/machineFeature";
import {
  UsageMeasure,
  UsageRange,
  UsageSort,
  defaultUsageView,
  usageColumns,
} from "@fleetfrog/protocol/domain/preferences";
import { totalTokens, UsageDay, UsageGrouping } from "@fleetfrog/protocol/domain/usage";

import { inColumnOrder } from "../overview/columnOrder.ts";
import { CurrentPreferences } from "../preferences/PreferencesService.ts";
import { SavePreference } from "../preferences/SavePreference.ts";
import { viewSaveNotice } from "../preferences/viewSaveNotice.ts";
import { LiveProjects } from "../projects/projectCommands.ts";
import { Today } from "../sessions/sessionQueries.ts";
import { LimitsStrip } from "./LimitsStrip.ts";
import { ReadLimits, RefreshLimits } from "./readLimits.ts";
import { ReadUsage, refreshUsage } from "./readUsage.ts";
import { TopSessions } from "./TopSessions.ts";
import { usageCsv } from "./usageCsv.ts";
import { countingText, describeCoverage, describeDays, extraColumns } from "./usageLabels.ts";
import { UsagePanel } from "./UsagePanel.ts";
import { UsageTable } from "./UsageTable.ts";
import { ColumnArrangement, UsageToolbar } from "./UsageToolbar.ts";
import {
  assignColors,
  chartedColors,
  defaultGrouping,
  defaultRange,
  filterNames,
  groupingAfter,
  isSameScope,
  SeriesColors,
  shownMeasure,
  UsagePeriod,
} from "./usageView.ts";

import type { UsageView as RememberedUsage } from "@fleetfrog/protocol/domain/preferences";
import type { UsageFilters } from "@fleetfrog/protocol/domain/usage";

import type { UsageScope } from "./usageView.ts";

const UsageRoute = AppRoute.subset(["Usage"]);
type UsageRoute = typeof UsageRoute.Type;
const OpenMenu = Schema.Literals(["range", "filter", "view"]);
const FilterName = Schema.Literals(filterNames);
const GroupId = Schema.NullOr(Schema.String);

const Message = UiSchema.TaggedEnum({
  ChoseRange: { range: UsageRange },
  ChoseDays: { from: UsageDay, to: UsageDay },
  Grouped: { by: UsageGrouping },
  Measured: { measure: UsageMeasure },
  Filtered: { name: FilterName, id: Schema.UndefinedOr(GroupId) },
  ClearedFilters: {},
  Drilled: { by: UsageGrouping, id: GroupId },
  Sorted: { sort: UsageSort, ascending: Schema.Boolean },
  Received: { period: UsagePeriod },
  Refined: {},
  ShowedMore: {},
  ToggledMenu: { menu: OpenMenu, open: Schema.Boolean },
  ArrangedColumns: { arrangement: ColumnArrangement },
  FinishedSave: { state: SaveState },
  Retried: {},
});

const filterRef = Html.ref("Filter usage", "button");
const focusFilter = HtmlCommand.focus(filterRef, () => Component.noop, { preventScroll: true });

const showFilter = HtmlCommand.scrollIntoView(filterRef, () => Component.noop, {
  block: "nearest",
});

const pageClass = `${clearsAppHeader} w-full space-y-4 px-4 py-5 text-sm sm:px-8 sm:py-6`;

const rowsAtOnce = 100;

const nothingFiltered = {
  project: undefined,
  repository: undefined,
  branch: undefined,
  machine: undefined,
  model: undefined,
  agent: undefined,
};

function filtersOf({
  search: { project, repository, branch, machine, model, agent },
}: UsageRoute): UsageFilters {
  return {
    ...(project !== undefined && { project }),
    ...(repository !== undefined && { repository }),
    ...(branch !== undefined && { branch }),
    ...(machine !== undefined && { machine }),
    ...(model !== undefined && { model }),
    ...(agent !== undefined && { agent }),
  };
}

function chosenDays({ search: { from, to } }: UsageRoute) {
  return from !== undefined && to !== undefined && from <= to ? { from, to } : null;
}

function periodOf(route: UsageRoute) {
  return { range: route.search.range ?? defaultRange, ...chosenDays(route) };
}

function scopeOf(route: UsageRoute): UsageScope {
  return { ...periodOf(route), ...filtersOf(route) };
}

function sortOf(
  { search: { by = defaultGrouping, sort, order } }: UsageRoute,
  measure: UsageMeasure,
) {
  return {
    sort: sort ?? (by === "day" ? "name" : measure),
    ascending: order === "ascending",
  } as const;
}

function patch(
  route: UsageRoute,
  search: Router.SearchPatch<UsageRoute>,
  history: "push" | "replace" = "replace",
) {
  const period = chosenDays(route) === null && { range: route.search.range ?? defaultRange };

  return Router.patchSearch(AppRoute, route, { ...period, ...search }, { history }).pipe(
    Command.asNoop,
  );
}

function remember(usage: RememberedUsage) {
  return Command.map(SavePreference.make({ patch: { usage } }), (state) =>
    Message.FinishedSave({ state }),
  );
}

function filterPatch(name: typeof FilterName.Type, id: string | null | undefined) {
  const decoded = Schema.decodeOption(AppRoute.cases.Usage.fields.search)({
    [name]: id === null ? "none" : id,
  });

  return { [name]: decoded._tag === "Some" ? decoded.value[name] : undefined };
}

function usedIds(
  usage: AsyncResult.AsyncResult<UsagePeriod, unknown>,
  chosen: string | null | undefined,
) {
  return [
    ...new Set([
      ...(AsyncResult.isSuccess(usage) ? usage.value.groups.map(({ id }) => id) : []),
      ...(chosen === undefined ? [] : [chosen]),
    ]),
  ];
}

export const UsageView = Html.component({
  name: "UsagePage",
  props: Schema.Struct({ route: UsageRoute, owner: Schema.String }),
  model: Schema.Struct({
    menu: Schema.NullOr(OpenMenu),
    colored: Schema.NullOr(UsageGrouping),
    colors: SeriesColors,
    refined: Schema.Boolean,
    rows: Schema.Int,
  }),
  message: Message,
  reads: { toasts: { provider: ToastProvider, optional: true } },
  queries: {
    fleet: fleetQuery,
    details: {
      ...repositoryQuery,
      args: ({ props: { route }, model: { menu } }) => {
        const { by, repository, branch } = route.search;

        return menu === "filter" ||
          by === "repository" ||
          by === "branch" ||
          Predicate.isNotNullish(repository) ||
          Predicate.isNotNullish(branch)
          ? repositoryQuery.args()
          : undefined;
      },
    },
    preferences: { query: CurrentPreferences, args: () => ({}) },
    day: { query: Today, args: () => ({}) },
    projects: { query: LiveProjects, args: ({ props: { owner } }) => ({ owner }) },
    usage: {
      query: ReadUsage,
      args: ({ props: { owner, route } }) => ({
        owner,
        by: route.search.by ?? defaultGrouping,
        ...scopeOf(route),
      }),
      onChange: (result) =>
        AsyncResult.isSuccess(result) && !result.waiting
          ? Message.Received({ period: result.value })
          : undefined,
    },
    repositories: {
      query: ReadUsage,
      args: ({ props: { owner, route }, model: { menu } }) =>
        menu === "filter" ? { owner, ...periodOf(route), by: "repository" as const } : undefined,
    },
    models: {
      query: ReadUsage,
      args: ({ props: { owner, route }, model: { menu } }) =>
        menu === "filter" ? { owner, ...periodOf(route), by: "model" as const } : undefined,
    },
    machines: {
      query: ReadUsage,
      args: ({ props: { owner, route }, model: { menu } }) =>
        menu === "filter" ? { owner, ...periodOf(route), by: "machine" as const } : undefined,
    },
  },
}).make({
  init: () => ({
    menu: null,
    colored: null,
    colors: {},
    refined: false,
    rows: rowsAtOnce,
  }),
  onPropsChange: ({ route }, previous) =>
    Equal.equals(route, previous.route) ? undefined : Message.Refined(),
  update: {
    ChoseRange: ($, { range }) =>
      $.evolve({ menu: null }).run(
        patch($.props.route, { range, from: undefined, to: undefined }),
        remember({ range }),
      ),
    ChoseDays: ($, { from, to }) => $.run(patch($.props.route, { range: undefined, from, to })),
    Grouped: ($, { by }) =>
      $.run(
        patch($.props.route, { by, sort: undefined, order: undefined }),
        remember({ by, sort: null }),
      ),
    Measured: ($, { measure }) => {
      const { route } = $.props;
      const { sort } = route.search;
      const sortsByAmount = sort === "cost" || sort === "tokens";

      return $.run(
        patch(route, { measure, ...(sortsByAmount && { sort: undefined, order: undefined }) }),
        remember({ measure }),
      );
    },
    Filtered: ($, { name, id }) =>
      $.model.menu === null
        ? $.run(patch($.props.route, filterPatch(name, id)), focusFilter, showFilter)
        : $.run(patch($.props.route, filterPatch(name, id))),
    ClearedFilters: ($) => $.run(patch($.props.route, nothingFiltered), focusFilter, showFilter),
    Drilled: ($, { by, id }) => {
      const { route } = $.props;
      const next = groupingAfter(by, filtersOf(route));

      return $.run(
        patch(
          route,
          {
            ...(by === "day"
              ? id !== null && { from: id, to: id, range: undefined }
              : filterPatch(by, id)),
            by: next,
            sort: undefined,
            order: undefined,
          },
          "push",
        ),
        focusFilter,
        showFilter,
      );
    },
    Sorted: ($, { sort, ascending }) =>
      $.run(
        patch($.props.route, { sort, order: ascending ? "ascending" : undefined }),
        remember({ sort: { by: sort, descending: !ascending } }),
      ),
    Received: ($, { period }) =>
      $.evolve({
        colored: period.by,
        colors: assignColors(
          period.by === $.model.colored ? $.model.colors : {},
          period,
          shownMeasure(period, $.props.route.search.measure),
        ),
      }),
    Refined: ($) => $.evolve({ refined: true, rows: rowsAtOnce }),
    ShowedMore: ($) => $.evolve({ rows: (rows) => rows + rowsAtOnce }),
    ToggledMenu: ($, { menu, open }) =>
      $.evolve({ menu: (current) => (open ? menu : current === menu ? null : current) }),
    ArrangedColumns: ($, { arrangement }) => $.run(remember(arrangement)),
    FinishedSave: ($, { state }) => $.send(ToastProvider, viewSaveNotice("usage", state)),
    Retried: ($) => $.run(refreshUsage.make({})),
  },
  view: (h, { menu, colored, colors: held, refined, rows }) => {
    const { route } = h.props;
    const { by = defaultGrouping, range = defaultRange } = route.search;
    const { projects, repositories, models, machines, preferences } = h.queries;
    const usage = keepLoaded(h.queries.usage);
    const filters = filtersOf(route);
    const filtering = Object.keys(filters).length > 0;
    const period = loadedValue(usage);
    const snapshot = AsyncResult.isSuccess(projects) ? projects.value : null;

    const names = {
      snapshot,
      fleet: currentFleet(h.queries.details) ?? currentFleet(h.queries.fleet),
    };

    const { columns = usageColumns, columnOrder = [] } = AsyncResult.isSuccess(preferences)
      ? preferences.value.usage
      : defaultUsageView;

    const toggle = (name: typeof OpenMenu.Type) => (open: boolean) =>
      Message.ToggledMenu({ menu: name, open });

    const isCurrent =
      period !== null && period.by === by && isSameScope(period.scope, scopeOf(route));

    const page = h.div.class(pageClass).children(
      h.h1.attrs({ tabindex: "-1", autofocus: "" }).class("sr-only").children("Usage"),
      LimitsStrip(h, {
        key: "limits",
        props: { owner: h.props.owner, holdsPage: !refined && !AsyncResult.isFailure(usage) },
      }),
      UsageToolbar(h, {
        range: {
          range,
          chosen: chosenDays(route),
          today: loadedValue(h.queries.day)?.today ?? null,
          open: menu === "range",
          onOpenChange: toggle("range"),
          onRange: (next) => Message.ChoseRange({ range: next }),
          onDays: (days) => Message.ChoseDays(days),
        },
        by,
        filter: {
          triggerRef: filterRef,
          filters,
          choices: {
            project: [...(snapshot?.projects.map(({ projectId }) => projectId) ?? []), null],
            repository: usedIds(repositories, filters.repository),
            machine: [
              ...new Set([
                ...machinesWith(snapshot?.machines ?? [], "sessions").map(
                  ({ machineId }) => machineId,
                ),
                ...(AsyncResult.isSuccess(machines)
                  ? machines.value.groups.flatMap(({ id }) => id ?? [])
                  : []),
                ...(filters.machine === undefined ? [] : [filters.machine]),
              ]),
            ],
            model: usedIds(models, filters.model),
            agent: HistoryTool.literals,
          },
          names,
          open: menu === "filter",
          onOpenChange: toggle("filter"),
          onFilter: (name, id) => Message.Filtered({ name, id }),
        },
        view: {
          columns,
          columnOrder,
          open: menu === "view",
          onOpenChange: toggle("view"),
          onChange: (arrangement) => Message.ArrangedColumns({ arrangement }),
          csv:
            menu === "view" && period !== null && isCurrent && period.groups.length > 0
              ? usageCsv(period, {
                  names,
                  ...sortOf(route, shownMeasure(period, route.search.measure)),
                })
              : null,
        },
        onGroup: (next) => Message.Grouped({ by: next }),
      }),
      RefreshNotice(h, {
        subject: "usage",
        results: [h.queries.usage],
        onRetry: Message.Retried(),
      }),
    );

    if (AsyncResult.isFailure(usage) && period === null) {
      return page.children(
        h.div.class("flex flex-col items-center gap-3 py-16 text-ink-muted").children(
          h.p.attr("role", "alert").children("Unable to load usage."),
          Button(h, {
            disabled: usage.waiting,
            focusableWhenDisabled: true,
            onPress: Message.Retried(),
          }).children("Try again"),
        ),
      );
    }

    if (period === null || AsyncResult.isInitial(projects)) {
      return page.children(refined ? PanelLoading(h, "Loading usage…") : pageLoadingMark(h));
    }

    const { total, uncounted, claudeUsageMayBeIncompleteBefore } = period;
    const measure = shownMeasure(period, route.search.measure);
    const colors = chartedColors(period.by === colored ? held : {}, period, measure);
    const sorting = sortOf(route, measure);

    const drillable =
      period.by === "day" ? period.from !== period.to : filters[period.by] === undefined;

    const coverage =
      claudeUsageMayBeIncompleteBefore && describeCoverage(claudeUsageMayBeIncompleteBefore);

    const counting = uncounted > 0 ? countingText(uncounted) : null;

    const report = h.div
      .attr("aria-busy", usage.waiting && !isCurrent ? "true" : undefined)
      .class("space-y-4 transition-opacity aria-busy:opacity-50");

    if (totalTokens(total) === 0) {
      return page.children(
        report.children(
          h.div
            .class("mx-auto flex max-w-md flex-col items-center gap-3 py-20 text-center")
            .children(
              Icon(h, ChartNoAxesColumn, "size-8 text-ink-muted"),
              h.h2
                .class("text-lg font-semibold")
                .children(filtering ? "No usage matches these filters" : "No usage in this period"),
              h.p
                .class("text-ink-muted")
                .children(
                  coverage ??
                    (filtering
                      ? `Nothing was recorded for ${describeDays(period)}.`
                      : "Tokens appear here once FleetFrog collects a session that reports usage."),
                ),
              filtering &&
                Button(h, { onPress: Message.ClearedFilters() }).children("Clear filters"),
              h.p
                .attr("role", "status")
                .class("text-[0.8125rem] text-ink-muted empty:hidden")
                .children(counting),
            ),
        ),
      );
    }

    return page.children(
      report.children(
        UsagePanel(h, {
          props: {
            period,
            measure,
            names,
            colors,
          },
          onEmit: (event) => event,
        }),
        UsageTable(h, {
          period,
          measure,
          names,
          colors,
          columns: inColumnOrder(extraColumns, columnOrder)
            .map(({ column }) => column)
            .filter((column) => columns.includes(column)),
          ...sorting,
          onSort: (sort) =>
            Message.Sorted({
              sort,
              ascending: sort === sorting.sort ? !sorting.ascending : sort === "name",
            }),
          rows,
          onShowMore: Message.ShowedMore(),
          onDrill: drillable ? (id) => Message.Drilled({ by: period.by, id }) : null,
        }),
        TopSessions(h, { period, measure, names, project: null }),
      ),
    );
  },
});

export const UsagePage = UsageView.pipe(
  Component.provide([
    ReadUsage.layer,
    ReadLimits.layer,
    RefreshLimits.layer,
    LiveProjects.layer,
    Today.layer,
    SavePreference.layer,
  ]),
);
