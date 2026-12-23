import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { ChartNoAxesColumn } from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { currentFleet, fleetQuery } from "#/rpc/fleetQuery.ts";
import { keepLoaded, loadedValue } from "#/rpc/keepLoaded.ts";
import { Button } from "#/ui/Button.ts";
import { Icon } from "#/ui/Icon.ts";
import { RefreshNotice } from "#/ui/RefreshNotice.ts";
import { HistoryTool } from "@fleetfrog/protocol/domain/history";
import {
  defaultUsageColumns,
  defaultUsageView,
  usageColumns,
} from "@fleetfrog/protocol/domain/preferences";
import { totalTokens, UsageGrouping } from "@fleetfrog/protocol/domain/usage";

import { CurrentPreferences } from "../preferences/PreferencesService.ts";
import { SavePreference } from "../preferences/SavePreference.ts";
import { LiveProjects } from "../projects/projectCommands.ts";
import { SaveState } from "../settings/SaveState.ts";
import { AmountFigure } from "./AmountFigure.ts";
import { FigureNotes } from "./FigureNotes.ts";
import { LimitsStrip } from "./LimitsStrip.ts";
import { ReadLimits, RefreshLimits } from "./readLimits.ts";
import { ReadUsage, refreshUsage } from "./readUsage.ts";
import { TopSessions } from "./TopSessions.ts";
import { UsageChart } from "./UsageChart.ts";
import {
  agentName,
  UsageAgentIcon,
  amountText,
  countingText,
  describeCoverage,
  describeDays,
  shortMoney,
  percent,
  shareText,
} from "./usageLabels.ts";
import { UsageTable } from "./UsageTable.ts";
import { UsageToolbar } from "./UsageToolbar.ts";
import {
  amountOf,
  assignColors,
  defaultGrouping,
  defaultMeasure,
  defaultRange,
  filterNames,
  groupingAfter,
  isSameScope,
  UsageMeasure,
  UsagePeriod,
  UsageRange,
  UsageSort,
} from "./usageView.ts";

import type { UsageFilters } from "@fleetfrog/protocol/domain/usage";

import type { UsageScope } from "./usageView.ts";

const UsageRoute = AppRoute.subset(["Usage"]);
type UsageRoute = typeof UsageRoute.Type;
const OpenMenu = Schema.Literals(["filter", "view", "figures"]);
const FilterName = Schema.Literals(filterNames);
const GroupId = Schema.NullOr(Schema.String);

const Message = UiSchema.TaggedEnum({
  ChoseRange: { range: UsageRange },
  Grouped: { by: UsageGrouping },
  Measured: { measure: UsageMeasure },
  Filtered: { name: FilterName, id: Schema.UndefinedOr(GroupId) },
  ClearedFilters: {},
  Drilled: { by: UsageGrouping, id: GroupId },
  Sorted: { sort: UsageSort, ascending: Schema.Boolean },
  Pointed: { position: Schema.NullOr(Schema.Finite) },
  Received: { period: UsagePeriod },
  ToggledMenu: { menu: OpenMenu, open: Schema.Boolean },
  ChoseColumns: { columns: Schema.Array(Schema.Literals(usageColumns)) },
  FinishedSave: { state: SaveState },
  Retried: {},
});

const filterRef = Html.ref("Filter usage", "button");
const focusFilter = HtmlCommand.focus(filterRef, () => Component.noop);

const nothingFiltered = {
  project: undefined,
  machine: undefined,
  model: undefined,
  agent: undefined,
};

function filtersOf({ search: { project, machine, model, agent } }: UsageRoute): UsageFilters {
  return {
    ...(project !== undefined && { project }),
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
  return Router.patchSearch(AppRoute, route, search, { history }).pipe(Command.asNoop);
}

function filterPatch(name: typeof FilterName.Type, id: string | null | undefined) {
  const decoded = Schema.decodeOption(AppRoute.cases.Usage.fields.search)({
    [name]: id === null ? "none" : id,
  });

  return { [name]: decoded._tag === "Some" ? decoded.value[name] : undefined };
}

export const UsageView = Html.component({
  name: "UsagePage",
  props: Schema.Struct({ route: UsageRoute, owner: Schema.String }),
  model: Schema.Struct({
    menu: Schema.NullOr(OpenMenu),
    cursor: Schema.NullOr(Schema.Finite),
    colored: Schema.NullOr(UsageGrouping),
    colors: Schema.Array(Schema.String),
    saved: SaveState,
  }),
  message: Message,
  queries: {
    fleet: fleetQuery,
    preferences: { query: CurrentPreferences, args: () => ({}) },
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
    models: {
      query: ReadUsage,
      args: ({ props: { owner, route }, model: { menu } }) =>
        menu === "filter" ? { owner, ...periodOf(route), by: "model" as const } : undefined,
    },
  },
}).make({
  init: () => ({
    menu: null,
    cursor: null,
    colored: null,
    colors: [],
    saved: SaveState.Idle(),
  }),
  update: {
    ChoseRange: ($, { range }) =>
      $.evolve({ cursor: null }).run(
        patch($.props.route, {
          range: range === defaultRange ? undefined : range,
          from: undefined,
          to: undefined,
        }),
      ),
    Grouped: ($, { by }) =>
      $.run(
        patch($.props.route, {
          by: by === defaultGrouping ? undefined : by,
          sort: undefined,
          order: undefined,
        }),
      ),
    Measured: ($, { measure }) => {
      const { route } = $.props;
      const sorting = route.search.sort;

      return $.run(
        patch(route, {
          measure: measure === defaultMeasure ? undefined : measure,
          ...((sorting === "cost" || sorting === "tokens") && {
            sort: undefined,
            order: undefined,
          }),
        }),
      );
    },
    Filtered: ($, { name, id }) =>
      $.model.menu === null
        ? $.run(patch($.props.route, filterPatch(name, id)), focusFilter)
        : $.run(patch($.props.route, filterPatch(name, id))),
    ClearedFilters: ($) => $.run(patch($.props.route, nothingFiltered), focusFilter),
    Drilled: ($, { by, id }) => {
      const { route } = $.props;
      const next = groupingAfter(by, filtersOf(route));

      return $.evolve({ cursor: null }).run(
        patch(
          route,
          {
            ...(by === "day"
              ? id !== null && { from: id, to: id, range: undefined }
              : filterPatch(by, id)),
            by: next === defaultGrouping ? undefined : next,
            sort: undefined,
            order: undefined,
          },
          "push",
        ),
        focusFilter,
      );
    },
    Sorted: ($, { sort, ascending }) =>
      $.run(patch($.props.route, { sort, order: ascending ? "ascending" : undefined })),
    Pointed: ($, { position }) => $.evolve({ cursor: position }),
    Received: ($, { period }) =>
      $.evolve({
        colored: period.by,
        colors: assignColors(
          period.by === $.model.colored ? $.model.colors : [],
          period,
          $.props.route.search.measure ?? defaultMeasure,
        ),
      }),
    ToggledMenu: ($, { menu, open }) =>
      $.evolve({ menu: (current) => (open ? menu : current === menu ? null : current) }),
    ChoseColumns: ($, { columns }) =>
      $.evolve({ saved: SaveState.Idle() }).run(
        Command.map(SavePreference.make({ patch: { usage: { columns } } }), (state) =>
          Message.FinishedSave({ state }),
        ),
      ),
    FinishedSave: ($, { state }) => $.evolve({ saved: state }),
    Retried: ($) => $.run(refreshUsage.make({})),
  },
  view: (h, { menu, cursor, colored, colors: held, saved }) => {
    const { route } = h.props;
    const { by = defaultGrouping, range = defaultRange } = route.search;
    const { projects, models, preferences } = h.queries;
    const usage = keepLoaded(h.queries.usage);
    const filters = filtersOf(route);
    const filtering = Object.keys(filters).length > 0;
    const period = loadedValue(usage);
    const snapshot = AsyncResult.isSuccess(projects) ? projects.value : null;
    const names = { snapshot, fleet: currentFleet(h.queries.fleet) };

    const { columns = defaultUsageColumns } = AsyncResult.isSuccess(preferences)
      ? preferences.value.usage
      : defaultUsageView;

    const toggle = (name: typeof OpenMenu.Type) => (open: boolean) =>
      Message.ToggledMenu({ menu: name, open });

    const page = h.div.class("w-full space-y-4 px-4 py-5 text-sm sm:px-8 sm:py-6").children(
      h.h1.attrs({ tabindex: "-1", autofocus: "" }).class("sr-only").children("Usage"),
      LimitsStrip(h, { key: "limits", props: { owner: h.props.owner } }),
      UsageToolbar(h, {
        range,
        days: chosenDays(route),
        by,
        filter: {
          triggerRef: filterRef,
          filters,
          choices: {
            project: [...(snapshot?.projects.map(({ projectId }) => projectId) ?? []), null],
            machine: snapshot?.machines.map(({ machineId }) => machineId) ?? [],
            model: [
              ...new Set([
                ...(AsyncResult.isSuccess(models) ? models.value.groups.map(({ id }) => id) : []),
                ...(filters.model === undefined ? [] : [filters.model]),
              ]),
            ],
            agent: HistoryTool.literals,
          },
          names,
          open: menu === "filter",
          onOpenChange: toggle("filter"),
          onFilter: (name, id) => Message.Filtered({ name, id }),
        },
        view: {
          columns,
          open: menu === "view",
          onOpenChange: toggle("view"),
          onChange: (next) => Message.ChoseColumns({ columns: next }),
        },
        onRange: (next) => Message.ChoseRange({ range: next }),
        onGroup: (next) => Message.Grouped({ by: next }),
      }),
      saved._tag === "Failed" &&
        h.p.attr("role", "alert").class("text-danger").children(saved.message),
      RefreshNotice(h, {
        subject: "usage",
        results: [h.queries.usage],
        onRetry: Message.Retried(),
      }),
    );

    if (AsyncResult.isFailure(usage) && !usage.waiting) {
      return page.children(
        h.div
          .class("flex flex-col items-center gap-3 py-16 text-ink-muted")
          .children(
            h.p.attr("role", "alert").children("Unable to load usage."),
            Button(h, { onPress: Message.Retried() }).children("Try again"),
          ),
      );
    }

    if (period === null || AsyncResult.isInitial(projects)) {
      return page.children(
        h.p
          .attr("role", "status")
          .class("py-16 text-center text-ink-muted")
          .children("Loading usage…"),
      );
    }

    const replacing =
      usage.waiting && (period.by !== by || !isSameScope(period.scope, scopeOf(route)));

    const { total, agents, uncounted, claudeUsageMayBeIncompleteBefore } = period;
    const tokens = totalTokens(total);
    const measure = total.cost === null ? "tokens" : (route.search.measure ?? defaultMeasure);
    const colors = assignColors(period.by === colored ? held : [], period, measure);
    const all = amountOf(measure, total).value;
    const sorting = sortOf(route, measure);

    const drillable =
      period.by === "day" ? period.from !== period.to : filters[period.by] === undefined;

    const coverage =
      claudeUsageMayBeIncompleteBefore && describeCoverage(claudeUsageMayBeIncompleteBefore);

    const counting = uncounted > 0 ? countingText(uncounted) : null;

    const report = h.div
      .attr("aria-busy", replacing ? "true" : undefined)
      .class("space-y-4 transition-opacity aria-busy:opacity-50");

    if (tokens === 0) {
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
        h.section
          .attr("aria-label", "Overview")
          .class(
            "grid gap-x-7 gap-y-5 rounded-xl border border-line bg-surface p-4 sm:p-5 lg:grid-cols-[18rem_minmax(0,1fr)]",
          )
          .children(
            h.div
              .class("flex flex-col justify-center gap-4 lg:border-e lg:border-line lg:pe-7")
              .children(
                h.div.class("space-y-2").children(
                  h.div
                    .attrs({ role: "group", "aria-label": "Show in chart" })
                    .class("-mx-3 grid gap-1")
                    .children(
                      UsageMeasure.literals.map((option) =>
                        h.button
                          .key(option)
                          .attrs({
                            type: "button",
                            "aria-pressed": option === measure ? "true" : "false",
                            title: amountText(option, amountOf(option, total)),
                          })
                          .disabled(option === "cost" && total.cost === null)
                          .on("click", Message.Measured({ measure: option }))
                          .class(
                            "flex items-baseline justify-between gap-2 rounded-lg px-3 py-1.5 text-start enabled:hover:bg-fill-hover/60 aria-pressed:bg-fill-hover",
                          )
                          .children(
                            h.span
                              .class("text-[0.9375rem] font-semibold")
                              .children(option === "cost" ? "Estimated cost" : "Tokens"),
                            h.span
                              .class("text-2xl font-semibold tracking-tight tabular-nums")
                              .children(
                                AmountFigure(h, {
                                  measure: option,
                                  amount: amountOf(option, total),
                                }),
                              ),
                          ),
                      ),
                    ),
                  FigureNotes(h, {
                    cost: amountOf("cost", total),
                    coverage,
                    counting,
                    open: menu === "figures",
                    onOpenChange: toggle("figures"),
                  }),
                ),
                h.ul.class("grid gap-1").children(
                  agents.map((agent) =>
                    h.li
                      .key(agent.id ?? "")
                      .class(
                        "grid min-h-7 grid-cols-[minmax(0,1fr)_auto_3.5rem] items-center gap-2",
                      )
                      .children(
                        h.span
                          .class("flex items-center gap-2 font-medium")
                          .children(
                            UsageAgentIcon(h, agent.id, "size-4 shrink-0"),
                            h.span
                              .attr("title", agentName(agent.id))
                              .class("min-w-0 truncate")
                              .children(agentName(agent.id)),
                          ),
                        h.span
                          .class("font-semibold tabular-nums")
                          .children(AmountFigure(h, { measure, amount: amountOf(measure, agent) })),
                        h.span
                          .class("text-end text-[0.8125rem] text-ink-muted tabular-nums")
                          .children(shareText(amountOf(measure, agent), all)),
                      ),
                  ),
                ),
                h.p
                  .class(
                    "flex justify-between gap-2 border-t border-line pt-3 text-[0.8125rem] text-ink-muted",
                  )
                  .children(
                    measure === "cost" ? "Saved by caching" : "Read from cache",
                    h.span
                      .class("font-semibold text-ink tabular-nums")
                      .children(
                        measure === "cost"
                          ? shortMoney(total.cacheSaving ?? 0)
                          : percent.format(total.cacheRead / tokens),
                      ),
                  ),
              ),
            UsageChart(h, {
              period,
              measure,
              names,
              colors,
              cursor,
              onPoint: (position) => Message.Pointed({ position }),
            }),
          ),
        UsageTable(h, {
          period,
          measure,
          names,
          colors,
          columns,
          ...sorting,
          onSort: (sort) =>
            Message.Sorted({
              sort,
              ascending: sort === sorting.sort ? !sorting.ascending : sort === "name",
            }),
          onDrill: drillable ? (id) => Message.Drilled({ by: period.by, id }) : null,
        }),
        TopSessions(h, { period, measure, names }),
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
    SavePreference.layer,
  ]),
);
