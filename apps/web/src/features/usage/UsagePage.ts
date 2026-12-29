import { Effect, Equal, Predicate, Redacted, Schema, Struct } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { Html, HtmlCommand, HtmlFiles } from "effect/ui/html";
import { ToastProvider } from "effect/ui/kit";
import { ChartNoAxesColumn } from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { currentFleet, fleetQuery, repositoryQuery } from "#/rpc/fleetQuery.ts";
import { keepLoaded, loadedValue } from "#/rpc/keepLoaded.ts";
import { Button } from "#/ui/Button.ts";
import { clearsAppHeader } from "#/ui/clearsAppHeader.ts";
import { Icon } from "#/ui/Icon.ts";
import { pageLoadingMark, paneLoadingMark, PanelLoading } from "#/ui/Loading.ts";
import { plural } from "#/ui/plural.ts";
import { RefreshNotice } from "#/ui/RefreshNotice.ts";
import { SaveState } from "#/ui/SaveState.ts";
import { ViewSwitch } from "#/ui/ViewSwitch.ts";
import {
  UsageMeasure,
  UsageRange,
  UsageSort,
  defaultUsageView,
  usageColumns,
} from "@fleetfrog/protocol/domain/preferences";
import { totalTokens, UsageDay, UsageGrouping } from "@fleetfrog/protocol/domain/usage";

import { inColumnOrder } from "../overview/columnOrder.ts";
import { FilterBar } from "../overview/filters/FilterBar.ts";
import { FieldId } from "../overview/filters/filterFields.ts";
import { PhoneView, rememberDetails, watchPhoneView } from "../overview/phoneDetails.ts";
import { preview, viewDraft } from "../overview/ViewDialog.ts";
import { CurrentPreferences } from "../preferences/PreferencesService.ts";
import { SavePreference, saveView } from "../preferences/SavePreference.ts";
import { viewSaveNotice } from "../preferences/viewSaveNotice.ts";
import { LiveProjects } from "../projects/projectCommands.ts";
import { Today } from "../sessions/sessionQueries.ts";
import { ActionsPanel } from "./ActionsPanel.ts";
import { ReadActionsUsage } from "./readActionsUsage.ts";
import { ReadUsage, refreshUsage } from "./readUsage.ts";
import { TopSessions } from "./TopSessions.ts";
import { usageCsv } from "./usageCsv.ts";
import { usageFilters, usagePeriodFilter } from "./usageFilters.ts";
import { countingText, describeDates, extraColumns } from "./usageLabels.ts";
import { UsagePanel } from "./UsagePanel.ts";
import { UsageTable } from "./UsageTable.ts";
import { ColumnArrangement, UsageToolbar } from "./UsageToolbar.ts";
import {
  assignColors,
  chartedColors,
  chosenDays,
  defaultGrouping,
  defaultRange,
  filterNames,
  groupingAfter,
  isSameScope,
  isBreakdown,
  SeriesColors,
  shownMeasure,
  UsagePeriod,
} from "./usageView.ts";

import type { UsageView as RememberedUsage } from "@fleetfrog/protocol/domain/preferences";
import type { UsageFilters } from "@fleetfrog/protocol/domain/usage";

import type { UsageScope } from "./usageView.ts";

const UsageRoute = AppRoute.subset(["Usage", "Project"]);
type UsageRoute = typeof UsageRoute.Type;
const FilterName = Schema.Literals(filterNames);
const GroupId = Schema.NullOr(Schema.String);

const csvFile = { name: Schema.String, text: Schema.Redacted(Schema.String) };

const downloadCsv = Command.make("Usage/downloadCsv", { args: csvFile }, ({ name, text }) =>
  HtmlFiles.download(
    new File([Redacted.value(text)], name, { type: "text/csv;charset=utf-8" }),
  ).pipe(Effect.as(Component.noop)),
);

const Message = UiSchema.TaggedEnum({
  RequestedExport: csvFile,
  Resized: PhoneView.fields,
  ChoseRange: { range: UsageRange },
  ChoseDays: { from: UsageDay, to: UsageDay },
  Grouped: { by: UsageGrouping },
  Measured: { measure: UsageMeasure },
  Filtered: { name: FilterName, id: Schema.UndefinedOr(GroupId) },
  ClearedFilters: { refocus: Schema.Boolean },
  Drilled: { by: UsageGrouping, id: GroupId },
  Sorted: { sort: UsageSort, ascending: Schema.Boolean },
  Received: { period: UsagePeriod },
  Refined: {},
  ShowedMore: {},
  ToggledView: { draft: viewDraft(ColumnArrangement) },
  OpenedFilter: { field: Schema.NullOr(FieldId) },
  ArrangedColumns: { arrangement: Schema.optionalKey(ColumnArrangement) },
  FinishedSave: { state: SaveState },
  Retried: {},
});

const headingRef = Html.ref("Usage heading", "h1");
const focusHeading = HtmlCommand.focus(headingRef, () => Component.noop);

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

function groupingOf(route: UsageRoute) {
  const { by } = route.search;

  return route._tag === "Project" && (by === undefined || by === "project")
    ? "model"
    : (by ?? defaultGrouping);
}

function filtersOf(route: UsageRoute): UsageFilters {
  const { repository, branch, machine, model, agent } = route.search;
  const project = route._tag === "Project" ? route.params.projectId : route.search.project;

  return {
    ...(project !== undefined && { project }),
    ...(repository !== undefined && { repository }),
    ...(branch !== undefined && { branch }),
    ...(machine !== undefined && { machine }),
    ...(model !== undefined && { model }),
    ...(agent !== undefined && { agent }),
  };
}

function periodOf(route: UsageRoute) {
  return { range: route.search.range ?? defaultRange, ...chosenDays(route.search) };
}

function choicesFor(route: UsageRoute) {
  return {
    ...periodOf(route),
    ...(route._tag === "Project" && { project: route.params.projectId }),
  };
}

function scopeOf(route: UsageRoute): UsageScope {
  return { ...periodOf(route), ...filtersOf(route) };
}

function sortOf(route: UsageRoute, measure: UsageMeasure) {
  const { sort, order } = route.search;
  const by = groupingOf(route);

  return {
    sort: sort ?? (by === "day" ? "name" : measure),
    ascending: order === "ascending",
  } as const;
}

function patch(
  route: UsageRoute,
  search: Router.SearchPatch<Extract<UsageRoute, { _tag: "Usage" }>>,
  history: "push" | "replace" = "replace",
) {
  const period = chosenDays(route.search) === null && { range: route.search.range ?? defaultRange };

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

export const UsageView = Html.component({
  name: "UsagePage",
  props: Schema.Struct({
    route: UsageRoute,
    owner: Schema.String,
    admin: Schema.optionalKey(Schema.Boolean),
  }),
  model: Schema.Struct({
    ...PhoneView.fields,
    viewing: viewDraft(ColumnArrangement),
    field: Schema.NullOr(FieldId),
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
      args: ({ props: { route }, model: { field } }) => {
        const { by, repository, branch } = route.search;

        return field === "repository" ||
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
    billing: {
      query: ReadActionsUsage,
      args: ({ props: { admin, owner, route } }) =>
        admin && route._tag === "Usage" ? { owner } : undefined,
    },
    actions: {
      dropPrevious: true,
      query: ReadActionsUsage,
      args: ({ props: { admin, owner, route } }) => {
        if (!admin || route._tag !== "Usage" || route.search.source !== "actions") {
          return undefined;
        }

        const days = chosenDays(route.search);

        return { owner, range: route.search.range ?? defaultRange, ...(days && { days }) };
      },
    },
    usage: {
      query: ReadUsage,
      args: ({ props: { owner, route } }) => ({
        owner,
        by: groupingOf(route),
        ...scopeOf(route),
      }),
      onChange: (result) =>
        AsyncResult.isSuccess(result) && !result.waiting
          ? Message.Received({ period: result.value })
          : undefined,
    },
    repositories: {
      query: ReadUsage,
      args: ({ props: { owner, route }, model: { field } }) =>
        field === "repository"
          ? { owner, ...choicesFor(route), by: "repository" as const }
          : undefined,
    },
    models: {
      query: ReadUsage,
      args: ({ props: { owner, route }, model: { field } }) =>
        field === "model" ? { owner, ...choicesFor(route), by: "model" as const } : undefined,
    },
    machines: {
      query: ReadUsage,
      args: ({ props: { owner, route }, model: { field } }) =>
        field === "machine" ? { owner, ...choicesFor(route), by: "machine" as const } : undefined,
    },
  },
}).make({
  init: () => ({
    phone: false,
    details: false,
    viewing: null,
    field: null,
    colored: null,
    colors: {},
    refined: false,
    rows: rowsAtOnce,
  }),
  onPropsChange: ({ route }, previous) =>
    Equal.equals(route, previous.route) ? undefined : Message.Refined(),
  update: {
    RequestedExport: ($, { name, text }) => $.run(downloadCsv.make({ name, text })),
    Resized: ($, { phone, details }) =>
      $.evolve({
        phone,
        details,
        ...(!phone && groupingOf($.props.route) === "type" && { viewing: null }),
      }),
    ChoseRange: ($, { range }) =>
      $.run(
        patch($.props.route, { range, from: undefined, to: undefined }),
        ...($.props.route._tag === "Usage" ? [remember({ range })] : []),
      ),
    ChoseDays: ($, { from, to }) => $.run(patch($.props.route, { range: undefined, from, to })),
    Grouped: ($, { by }) =>
      $.run(
        patch($.props.route, { by, sort: undefined, order: undefined }),
        ...($.props.route._tag === "Usage" ? [remember({ by, sort: null })] : []),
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
    Filtered: ($, { name, id }) => $.run(patch($.props.route, filterPatch(name, id))),
    ClearedFilters: ($, { refocus }) =>
      $.run(patch($.props.route, nothingFiltered), ...(refocus ? [focusHeading] : [])),
    Drilled: ($, { by, id }) => {
      const { route } = $.props;

      if (isBreakdown(by)) {
        return $;
      }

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
        focusHeading,
      );
    },
    Sorted: ($, { sort, ascending }) =>
      $.run(
        patch($.props.route, { sort, order: ascending ? "ascending" : undefined }),
        ...($.props.route._tag === "Usage"
          ? [remember({ sort: { by: sort, descending: !ascending } })]
          : []),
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
    ToggledView: ($, { draft }) => $.evolve({ viewing: draft }),
    OpenedFilter: ($, { field }) => $.evolve({ field }),
    ArrangedColumns: ($, { arrangement }) => {
      const details = $.model.viewing?.details ?? $.model.details;

      const next = $.evolve({ viewing: null, details }).run(
        ...rememberDetails("usage", { current: $.model.details, details }),
      );

      return arrangement === undefined
        ? next
        : next.run(
            Command.map(saveView($.queries.preferences, "usage", arrangement), (state) =>
              Message.FinishedSave({ state }),
            ),
          );
    },
    FinishedSave: ($, { state }) => $.send(ToastProvider, viewSaveNotice("usage", state)),
    Retried: ($) => $.run(refreshUsage.make({})),
  },
  subscriptions: () => [watchPhoneView("usage", Message.Resized)],
  view: (h, { phone, details, viewing, colored, colors: held, refined, rows }) => {
    const { route } = h.props;
    const { range = defaultRange } = route.search;
    const by = groupingOf(route);
    const project = route._tag === "Project" ? route.params.projectId : null;
    const { projects, repositories, models, machines, preferences } = h.queries;
    const usage = keepLoaded(h.queries.usage);
    const filters = filtersOf(route);
    const filtering = Object.keys(filters).some((name) => name !== "project" || project === null);
    const period = loadedValue(usage);
    const projectsLoading = AsyncResult.isInitial(projects);
    const snapshot = AsyncResult.isSuccess(projects) ? projects.value : null;

    const names = {
      snapshot,
      fleet: currentFleet(h.queries.details) ?? currentFleet(h.queries.fleet),
    };

    const { columns = usageColumns, columnOrder = [] } =
      preview(viewing) ??
      (AsyncResult.isSuccess(preferences) ? preferences.value.usage : defaultUsageView);

    const scope = scopeOf(route);
    const isCurrent = period !== null && period.by === by && isSameScope(period.scope, scope);

    const reportSearch = {
      ...Struct.omit(scope, ["project"]),
      by,
      ...Struct.pick(route.search, ["measure", "sort", "order"]),
    };

    const billing = loadedValue(h.queries.billing);
    const actions = h.queries.actions;
    const requested = route._tag === "Usage" && route.search.source === "actions" && h.props.admin;
    const result = AsyncResult.isSuccess(actions) ? actions.value.result : undefined;

    const visible =
      route._tag === "Usage" &&
      h.props.admin &&
      billing?.result === "Available" &&
      (!requested || result !== null);

    const showing = visible && requested;

    const navigation = visible
      ? ViewSwitch(h, {
          label: "Usage view",
          views: [
            {
              label: "Coding agents",
              isShown: !showing,
              href: AppRoute.Usage.href({ search: Struct.omit(route.search, ["source"]) }),
            },
            {
              label: "GitHub Actions",
              isShown: Boolean(showing),
              href: AppRoute.Usage.href({ search: { ...route.search, source: "actions" } }),
            },
          ],
        })
      : undefined;

    const picker = usagePeriodFilter<typeof Message.Type>({
      range,
      days: chosenDays(route.search),
      today: showing ? billing.today : (loadedValue(h.queries.day)?.today ?? null),
      onRange: (next) => Message.ChoseRange({ range: next }),
      onDays: (days) => Message.ChoseDays(days),
    });

    const page = h.div.class(project === null ? pageClass : "space-y-4 text-sm").children(
      (project === null ? h.h1 : h.h3)
        .ref(headingRef)
        .attrs({ tabindex: "-1", autofocus: project === null ? "" : undefined })
        .class("sr-only")
        .children("Usage"),
      phone && navigation ? navigation : null,
    );

    if (requested && AsyncResult.isInitial(h.queries.billing)) {
      return page.children(pageLoadingMark(h, "Hub"));
    }

    if (requested && billing?.result === "Unavailable" && result !== null) {
      return page.children(
        h.p.attr("role", "alert").children("Unable to load usage. Try again later."),
      );
    }

    if (showing && navigation) {
      const report = Predicate.isObject(result) ? result : null;

      return page.children(
        FilterBar(h, {
          key: "actions",
          shown: true,
          ...(!phone && { navigation }),
          period: picker,
          filters: [],
          search: null,
          actions: [],
          status: { text: null, hint: null, note: null, searching: false },
          onClear: Message.ClearedFilters({ refocus: false }),
        }),
        report
          ? ActionsPanel(h, { key: report.from + report.to, props: { report } })
          : AsyncResult.isFailure(actions) || result === "Unavailable"
            ? h.p.attr("role", "alert").children("Unable to load runner costs. Try again later.")
            : PanelLoading(h, "Loading runner costs…"),
      );
    }

    const agents = page.children(
      UsageToolbar(h, {
        navigation: phone ? undefined : navigation,
        summary: period && `${plural(period.total.sessions, "session")} · ${describeDates(period)}`,
        period: picker,
        outdated: usage.waiting && !isCurrent,
        filters: usageFilters({
          withinProject: project !== null,
          filters,
          names,
          projectsLoading,
          reads: { model: models, repository: repositories, machine: machines },
          onFilter: (name, id) => Message.Filtered({ name, id }),
        }),
        by,
        hasFast: period?.hasFast ?? false,
        view: {
          columns,
          columnOrder,
          usageHref:
            project === null ? null : AppRoute.Usage.href({ search: { ...reportSearch, project } }),
          ...(phone && { phoneDetails: details }),
          draft: viewing,
          onDraft: (draft) => Message.ToggledView({ draft }),
          onApply: (arrangement) =>
            Message.ArrangedColumns(
              Equal.equals(arrangement, { columns, columnOrder }) ? {} : { arrangement },
            ),
        },
        onExport:
          isCurrent && period.groups.length > 0
            ? () => {
                const { name, text } = usageCsv(period, {
                  names,
                  ...sortOf(route, shownMeasure(period, route.search.measure)),
                });

                return Message.RequestedExport({ name, text: Redacted.make(text) });
              }
            : null,
        onGroup: (next) => Message.Grouped({ by: next }),
        onClear: Message.ClearedFilters({ refocus: false }),
        onOpened: (field) => Message.OpenedFilter({ field }),
      }),
      RefreshNotice(h, {
        subject: "usage",
        results: [h.queries.usage],
        onRetry: Message.Retried(),
      }),
    );

    if (AsyncResult.isFailure(usage) && period === null) {
      return agents.children(
        h.div.class("flex flex-col items-center gap-3 py-16 text-ink-muted").children(
          h.p.attr("role", "alert").children("Unable to load usage."),
          Button(h, {
            className: "max-md:min-h-11",
            disabled: usage.waiting,
            focusableWhenDisabled: true,
            onPress: Message.Retried(),
          }).children("Try again"),
        ),
      );
    }

    if (period === null || projectsLoading) {
      if (project !== null) {
        return agents.children(paneLoadingMark(h, "Hub"));
      }

      return agents.children(
        refined ? PanelLoading(h, "Loading usage…") : pageLoadingMark(h, "Hub"),
      );
    }

    const simple = phone && !(viewing?.preview ? (viewing.details ?? details) : details);
    const { total, uncounted } = period;
    const measure = shownMeasure(period, route.search.measure);
    const colors = chartedColors(period.by === colored ? held : {}, period, measure);
    const sorting = sortOf(route, measure);

    const drillable =
      period.by === "day"
        ? period.from !== period.to
        : !isBreakdown(period.by) && filters[period.by] === undefined;

    const counting = uncounted > 0 ? countingText(uncounted) : null;

    const report = h.div
      .attr("aria-busy", usage.waiting && !isCurrent ? "true" : undefined)
      .class("space-y-4 transition-opacity aria-busy:opacity-50");

    if (totalTokens(total) === 0) {
      return agents.children(
        report.children(
          h.div
            .class("mx-auto flex max-w-md flex-col items-center gap-3 py-20 text-center")
            .children(
              Icon(h, ChartNoAxesColumn, "size-8 text-ink-muted"),
              h.h2
                .class("text-lg font-semibold")
                .children(
                  filtering ? "No usage matches these filters" : "No usage recorded in this period",
                ),
              !filtering &&
                h.p
                  .class("text-ink-muted")
                  .children("Try another period or check that your sessions report usage."),
              filtering &&
                Button(h, {
                  className: "max-md:min-h-11",
                  onPress: Message.ClearedFilters({ refocus: true }),
                }).children("Clear filters"),
              h.p
                .attr("role", "status")
                .class("text-[0.8125rem] text-ink-muted empty:hidden")
                .children(counting),
            ),
        ),
      );
    }

    return agents.children(
      report.children(
        UsagePanel(h, {
          props: { simple, period, measure, names, colors },
          onEmit: (event) => event,
        }),
        UsageTable(h, {
          simple,
          period,
          measure,
          names,
          colors,
          columns:
            simple || period.by === "type"
              ? []
              : inColumnOrder(extraColumns, columnOrder)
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
        (project === null || period.topSessions[measure].length > 0) &&
          TopSessions(h, {
            period,
            measure,
            names,
            origin:
              route._tag === "Usage"
                ? { usage: route.search }
                : { project: route.params.projectId, usage: reportSearch },
          }),
      ),
    );
  },
});

export const UsagePage = UsageView.pipe(
  Component.provide([
    ReadActionsUsage.layer,
    ReadUsage.layer,
    LiveProjects.layer,
    Today.layer,
    SavePreference.layer,
  ]),
);
