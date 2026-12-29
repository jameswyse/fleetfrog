import { Option, Schema, Struct } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { AppRoute, insightNames } from "#/app/routes.ts";
import { isFinal } from "#/rpc/clientFailure.ts";
import { currentFleet, repositoryQuery } from "#/rpc/fleetQuery.ts";
import { loadedValue, withPrevious, type LoadResult } from "#/rpc/keepLoaded.ts";
import { Button, Spinner } from "#/ui/Button.ts";
import { clearsAppHeader } from "#/ui/clearsAppHeader.ts";
import { paneLoadingMark } from "#/ui/Loading.ts";
import { PageTabs } from "#/ui/PageTabs.ts";
import { RefreshNotice } from "#/ui/RefreshNotice.ts";
import { HistoryTool } from "@fleetfrog/protocol/domain/history";
import { InsightSection } from "@fleetfrog/protocol/domain/insights";
import { machinesWith } from "@fleetfrog/protocol/domain/machineFeature";
import { UsageRange } from "@fleetfrog/protocol/domain/preferences";
import { UsageDay } from "@fleetfrog/protocol/domain/usage";

import { facetOptions } from "../overview/facetFields.ts";
import { FilterBar } from "../overview/filters/FilterBar.ts";
import { isFiltered, singleFilter } from "../overview/filters/pageFilters.ts";
import { LoadFailed } from "../overview/LoadFailed.ts";
import { LiveProjects } from "../projects/projectCommands.ts";
import { Today } from "../sessions/sessionQueries.ts";
import { usagePeriodFilter } from "../usage/usageFilters.ts";
import { groupFilterPicture, groupName } from "../usage/usageLabels.ts";
import { chosenDays, defaultRange, groupKey, isSameScope } from "../usage/usageView.ts";
import { Comparisons } from "./Comparisons.ts";
import { InsightTotals } from "./InsightTotals.ts";
import {
  ReadStored,
  presetOf,
  ReadOverview,
  ReadInsights,
  ReadSkills,
  refreshInsights,
} from "./readInsights.ts";
import { ReportPreview, skillFindings, toolFindings, turnFindings } from "./ReportPreview.ts";
import { Skills } from "./Skills.ts";
import { TurnTimes } from "./TurnTimes.ts";

const InsightsRoute = AppRoute.subset(["Insights"]);
type InsightsRoute = typeof InsightsRoute.Type;
const Field = Schema.Literals(["agent", "model", "project", "repository", "machine"]);

const Message = UiSchema.TaggedEnum({
  ToggledTotals: {},
  ChoseRange: { range: UsageRange },
  ChoseDays: { from: UsageDay, to: UsageDay },
  Filtered: { name: Field, id: Schema.UndefinedOr(Schema.String) },
  Grouped: { by: Schema.Literals(["project", "week"]) },
  Sorted: { by: Schema.Literals(["duration", "count", "failed"]) },
  SortedSkills: { by: Schema.Literals(["characters", "loads", "repeats", "latest"]) },
  Expanded: { section: Schema.Literals(["tools", "models", "time", "skills"]) },
  ClearedFilters: {},
  Retried: {},
});

function scopeOf(route: InsightsRoute) {
  const { range = defaultRange } = route.search;
  const filters = Struct.pick(route.search, Field.literals);

  return { range, ...chosenDays(route.search), ...filters };
}

function patch(route: InsightsRoute, search: Router.SearchPatch<InsightsRoute>) {
  return Router.patchSearch(AppRoute, route, search, { history: "replace" }).pipe(Command.asNoop);
}

export const InsightsView = Html.component({
  name: "InsightsPage",
  props: Schema.Struct({ owner: Schema.String, route: InsightsRoute }),
  model: Schema.Struct({ totalsOpen: Schema.Boolean }),
  message: Message,
  queries: {
    fleet: repositoryQuery,
    projects: { query: LiveProjects, args: ({ props: { owner } }) => ({ owner }) },
    day: { query: Today, args: () => ({}) },
    stored: {
      dropPrevious: true,
      restore: false,
      query: ReadStored,
      args: ({ props: { owner, route } }) => {
        const { preset } = presetOf(scopeOf(route));
        const { tab } = route.search;

        return preset ? { owner, range: preset, ...(tab && { tab }) } : undefined;
      },
    },
    overview: {
      dropPrevious: true,
      restore: false,
      query: ReadOverview,
      args: ({ props: { owner, route } }) =>
        route.search.tab ? undefined : { owner, ...scopeOf(route) },
    },
    tools: {
      dropPrevious: true,
      restore: false,
      query: ReadInsights,
      args: ({ props: { owner, route } }) =>
        route.search.tab ? undefined : { owner, section: "tools" as const, ...scopeOf(route) },
    },
    insights: {
      dropPrevious: true,
      restore: false,
      query: ReadInsights,
      args: ({ props: { owner, route } }) => ({
        owner,
        section: route.search.tab ?? "turns",
        ...scopeOf(route),
      }),
    },
    skills: {
      dropPrevious: true,
      restore: false,
      query: ReadSkills,
      args: ({ props: { owner, route } }) =>
        !route.search.tab || route.search.tab === "skills"
          ? { owner, ...scopeOf(route) }
          : undefined,
    },
  },
}).make({
  init: () => ({ totalsOpen: false }),
  update: {
    ToggledTotals: ($) => $.evolve({ totalsOpen: !$.model.totalsOpen }),
    ChoseRange: ($, { range }) =>
      $.run(patch($.props.route, { range, from: undefined, to: undefined })),
    ChoseDays: ($, { from, to }) => $.run(patch($.props.route, { range: undefined, from, to })),
    Filtered: ($, { name, id }) => {
      const chosen = Schema.decodeOption(AppRoute.cases.Insights.fields.search)({ [name]: id });

      return $.run(
        patch($.props.route, { [name]: chosen._tag === "Some" ? chosen.value[name] : undefined }),
      );
    },
    Grouped: ($, { by }) =>
      $.run(patch($.props.route, { by: by === "week" ? by : undefined, time: undefined })),
    Sorted: ($, { by }) =>
      $.run(patch($.props.route, { sort: by === "duration" ? undefined : by })),
    SortedSkills: ($, { by }) =>
      $.run(patch($.props.route, { skillSort: by === "characters" ? undefined : by })),
    Expanded: ($, { section }) =>
      $.run(patch($.props.route, { [section]: $.props.route.search[section] ? undefined : "all" })),
    ClearedFilters: ($) =>
      $.run(
        patch($.props.route, {
          agent: undefined,
          project: undefined,
          repository: undefined,
          model: undefined,
          machine: undefined,
        }),
      ),
    Retried: ($) => $.run(refreshInsights.make({})),
  },
  view: (h, { totalsOpen }) => {
    const { route } = h.props;
    const scope = scopeOf(route);
    const { tab } = route.search;
    const { projects, stored } = h.queries;
    const saved = loadedValue(stored);
    const fallback = saved && isSameScope(scope, saved.scope) ? saved : null;

    const fromStored = <A>(value: A | undefined) =>
      value && fallback ? { ...value, from: fallback.from, to: fallback.to, scope } : null;

    const part = tab === "skills" ? "filters" : (tab ?? "turns");
    const overview = withPrevious(h.queries.overview, tab ? null : fromStored(fallback?.overview));
    const insights = withPrevious(h.queries.insights, fromStored(fallback?.[part]));
    const tools = withPrevious(h.queries.tools, tab ? null : fromStored(fallback?.tools));

    const skills = withPrevious(
      h.queries.skills,
      fromStored(fallback?.skills && { skills: fallback.skills }),
    );

    const reads: readonly LoadResult[] = [overview, insights, tools, skills];

    const refused = [...reads, stored].some((read) =>
      Option.exists(AsyncResult.error(read), isFinal),
    );

    const report = refused ? null : loadedValue(insights);
    const totals = refused ? null : loadedValue(overview);
    const calls = refused ? null : loadedValue(tools);
    const result = refused ? null : loadedValue(skills);
    const primary = tab ? report : totals;

    const refreshing =
      !refused && reads.some((read: LoadResult) => read.waiting && loadedValue(read) !== null);

    const samePeriod = (value: NonNullable<typeof primary> | NonNullable<typeof result>) =>
      isSameScope(scope, value.scope) &&
      (!primary || (value.from === primary.from && value.to === primary.to));

    const matching = report && samePeriod(report) ? report : null;
    const toolsReport = calls && samePeriod(calls) ? calls : null;
    const snapshot = AsyncResult.isSuccess(projects) ? projects.value : null;
    const fleet = currentFleet(h.queries.fleet);
    const names = { snapshot, fleet };

    const failed =
      AsyncResult.isFailure(insights) ||
      Boolean(report && !matching && !insights.waiting && !overview.waiting);

    const toolsFailed =
      AsyncResult.isFailure(tools) ||
      Boolean(calls && !toolsReport && !tools.waiting && !overview.waiting);

    const models = [
      { source: matching, failed },
      ...(!tab
        ? [
            { source: toolsReport, failed: toolsFailed },
            { source: totals, failed: AsyncResult.isFailure(overview) },
          ]
        : []),
    ];

    const choices = {
      agent: HistoryTool.literals,
      model: models.flatMap(({ source }) => source?.modelChoices ?? []),
      machine: [
        ...machinesWith(snapshot?.machines ?? [], "sessions").map(({ machineId }) => machineId),
        ...(matching?.machines ?? []),
      ],
      repository: matching?.repositories ?? [],
      project: [...(snapshot?.projects.map(({ projectId }) => projectId) ?? []), null],
    };

    const fromReport = (problem: string) => ({
      loading: matching === null && !failed,
      problem: matching === null && failed ? problem : null,
    });

    const projectsLoading = AsyncResult.isInitial(projects);

    const fetched = {
      agent: null,
      model: {
        loading: models.some((entry) => !entry.source && !entry.failed),
        problem: models.some((entry) => entry.failed)
          ? models.some(({ source }) => source)
            ? "Some models could not be loaded."
            : "Unable to load models."
          : null,
      },
      project: {
        loading: projectsLoading,
        problem: snapshot === null && !projectsLoading ? "Unable to load projects." : null,
      },
      repository: fromReport("Unable to load repositories."),
      machine: fromReport("Unable to load machines."),
    };

    const filters = Field.literals.map((name) => {
      const chosen = scope[name];

      const label = (id: string) =>
        name === "model" && id === "none"
          ? "Mixed or unknown"
          : groupName(name, id === "none" ? null : id, names);

      return singleFilter({
        id: name === "agent" ? "provider" : name,
        picture: (id) => groupFilterPicture(name, id === "none" ? null : id, names),
        label,
        active: chosen === undefined ? undefined : groupKey(chosen),
        options: facetOptions(null, choices[name].map(groupKey), label),
        ...(fetched[name] && { fetched: fetched[name] }),
        onChange: (id) => Message.Filtered({ name, id }),
      });
    });

    const clear = Message.ClearedFilters();
    const retry = Message.Retried();

    const href = (section?: InsightSection, preview = false) =>
      AppRoute.Insights.href({
        search: {
          ...Struct.omit(route.search, preview ? ["tab", "sort", "skillSort"] : ["tab"]),
          ...(section && { tab: section }),
        },
      });

    const usage = AppRoute.Usage.href({
      search: {
        ...Struct.pick(route.search, Field.literals),
        ...(chosenDays(route.search) ?? { range: scope.range }),
        measure: "cost",
      },
    });

    const sessions =
      totals && scope.repository === undefined && scope.model === undefined
        ? AppRoute.Sessions.href({
            search: {
              from: totals.from,
              to: totals.to,
              ...(scope.project !== undefined && { projects: [scope.project] }),
              ...(scope.machine && { machines: [scope.machine] }),
              ...(scope.agent && { agents: [scope.agent] }),
            },
          })
        : null;

    const custom = chosenDays(route.search);
    const interval = primary ?? matching ?? toolsReport;

    const dayCount = interval
      ? (Date.parse(interval.to) - Date.parse(interval.from)) / 86_400_000 + 1
      : 0;

    const period =
      dayCount === 1
        ? interval?.scope.from
          ? "on the previous day"
          : "yesterday"
        : `in the previous ${dayCount} days`;

    const title = tab ? insightNames[tab] : "Insights";

    const page = h.div
      .class(
        `${clearsAppHeader} @container/page w-full space-y-4 px-4 py-5 text-sm sm:px-8 sm:py-6 @max-[36rem]/page:[&_[aria-label=Period]_button]:min-w-[44px]`,
      )
      .children(
        h.h1.attrs({ tabindex: "-1", autofocus: "" }).class("sr-only").children(title),
        FilterBar(h, {
          key: "insights-filters",
          shown: true,
          filters,
          onClear: clear,
          actions: [],
          status: {
            text: null,
            hint: null,
            note: null,
            searching: false,
          },
          search: null,
          period: usagePeriodFilter<typeof Message.Type>({
            range: scope.range,
            days: custom,
            today: loadedValue(h.queries.day)?.today ?? null,
            onRange: (range) => Message.ChoseRange({ range }),
            onDays: (days) => Message.ChoseDays(days),
          }),
        }),
        h.div.class("flex border-b border-line").children(
          PageTabs(h, {
            label: "Insights",
            tabs: [
              { label: "Overview", href: href(), current: !tab },
              ...InsightSection.literals.map((section) => ({
                label: insightNames[section],
                href: href(section),
                current: tab === section,
              })),
            ],
          }).class(
            "max-md:flex-wrap max-md:[&_a]:min-w-[44px] max-md:[&_a]:max-w-full max-md:[&_a]:whitespace-normal",
            "@max-[22rem]/page:-mx-1 @max-[22rem]/page:gap-0 @max-[22rem]/page:text-[0.8125rem] @max-[22rem]/page:[&_a]:px-1 @max-[22rem]/page:[&_[aria-current]]:after:inset-x-1",
          ),
          h.span
            .attr("role", "status")
            .class("ml-auto flex w-6 shrink-0 items-center justify-end text-ink-muted")
            .children(
              refreshing && Spinner(h, "", "size-3.5"),
              refreshing && h.span.class("sr-only").children("Refreshing insights"),
            ),
        ),
        RefreshNotice(h, {
          subject: "insights",
          results: reads,
          onRetry: retry,
        }),
      );

    const failure = (key: string, message: string, waiting: boolean) =>
      LoadFailed(h, {
        key,
        props: { message, waiting },
        onEmit: () => retry,
      });

    if (refused) {
      return page.children(
        failure(
          "failure",
          "Unable to load insights.",
          reads.some((read) => read.waiting),
        ),
      );
    }

    const pending = Math.max(primary?.uncounted ?? 0, matching?.uncounted ?? 0) > 0;
    const filtered = isFiltered(filters);
    const skillReport = result && samePeriod(result) ? result : null;

    const datesDiffer =
      result && !skillReport && !skills.waiting && !insights.waiting && !overview.waiting;

    const skillFailure = Boolean(datesDiffer) || AsyncResult.isFailure(skills);

    const content = h.div.class(
      "space-y-4 @max-[36rem]/page:[&_:is(button,summary,section_a)]:min-h-[44px] @max-[36rem]/page:[&_:is(button,summary,section_a)]:min-w-[44px]",
    );

    const empty = (message: string) =>
      h.div
        .class("flex flex-col items-center gap-3 py-12 text-center text-ink-muted")
        .children(
          h.p.children(
            pending
              ? "Insights will appear as sessions are read."
              : filtered
                ? "No results match these filters."
                : message,
          ),
          filtered && Button(h, { onPress: clear }).children("Clear filters"),
        );

    const noResults =
      !tab &&
      totals &&
      !totals.current.sessions &&
      !totals.current.tokens &&
      matching &&
      !matching.current.models.length &&
      toolsReport &&
      !toolsReport.current.tools.length &&
      skillReport &&
      !skillReport.skills.length;

    const emptyStatus = h.p
      .attr("role", "status")
      .class("text-ink-muted empty:sr-only")
      .children(
        noResults &&
          !refreshing &&
          !pending &&
          (filtered
            ? "No results match these filters."
            : "No activity in this period. Try a longer date range."),
      );

    if (
      !tab &&
      !totals &&
      !matching &&
      !toolsReport &&
      !skillReport &&
      !reads.some((read) => AsyncResult.isFailure(read))
    ) {
      return page.children(paneLoadingMark(h, "Hub"), emptyStatus);
    }

    if (!tab) {
      const turns = matching;

      const retryPreviews =
        (failed && !turns) || (toolsFailed && !toolsReport) || (skillFailure && !skillReport);

      return page.children(
        content.children(
          !totals && AsyncResult.isFailure(overview)
            ? failure("overview-failure", "Unable to load totals.", overview.waiting)
            : InsightTotals(h, {
                period,
                report: totals,
                calls: toolsReport,
                callsFailed: toolsFailed,
                usage,
                sessions,
                totalsOpen,
                onToggle: Message.ToggledTotals(),
                trends: scope.from && scope.to ? scope.from !== scope.to : scope.range !== "today",
              }),
          h.div.class("grid gap-4 @min-[48rem]/page:grid-cols-3").children(
            ReportPreview(h, {
              label: insightNames.turns,
              href: href("turns"),
              findings: turns && turnFindings(turns, period),
              failed,
            }),
            ReportPreview(h, {
              label: insightNames.tools,
              href: href("tools", true),
              findings: toolsReport && toolFindings(toolsReport),
              failed: toolsFailed,
            }),
            ReportPreview(h, {
              label: insightNames.skills,
              href: href("skills", true),
              findings:
                skillReport && (skillReport.skills.length > 0 || !skillFailure)
                  ? skillFindings(skillReport.skills)
                  : null,
              failed: skillFailure,
              empty: pending
                ? "Skill loads will appear as sessions are read."
                : filtered
                  ? "No skill loads match these filters."
                  : "No skill loads in this period.",
            }),
          ),
          retryPreviews &&
            Button(h, { onPress: retry, size: "compact" }).children("Retry previews"),
        ),
        emptyStatus,
      );
    }

    const unavailableReport = () =>
      page.children(
        failed
          ? failure("failure", "Unable to load insights.", insights.waiting)
          : paneLoadingMark(h, "Hub"),
      );

    if (tab === "skills") {
      if (!skillReport) {
        const message = datesDiffer
          ? "Skills cover a different period. Refresh Insights."
          : "Unable to load skills.";

        return page.children(
          content.children(
            skillFailure
              ? failure("skill-failure", message, skills.waiting)
              : paneLoadingMark(h, "Hub"),
          ),
        );
      }

      if (!skillReport.skills.length && !matching) {
        return unavailableReport();
      }

      return page.children(
        content.children(
          skillReport.skills.length
            ? Skills(h, {
                names,
                skills: skillReport.skills,
                order: route.search.skillSort ?? "characters",
                all: route.search.skills === "all",
                onSort: (by) => Message.SortedSkills({ by }),
                onToggle: Message.Expanded({ section: "skills" }),
              })
            : empty("No skill loads in this period. Try a longer date range."),
        ),
      );
    }

    if (!report) {
      return unavailableReport();
    }

    const { current, previous } = report;

    if (!current.tools.length && !current.models.length && !current.time.length) {
      return page.children(
        content.children(
          empty(
            tab === "tools"
              ? "No tool calls in this period. Try a longer date range."
              : "No turns in this period. Try a longer date range.",
          ),
        ),
      );
    }

    return page.children(
      content.children(
        tab === "turns" &&
          TurnTimes(h, {
            period,
            names,
            time: current.time,
            previous: previous.time,
            by: route.search.by ?? "project",
            all: route.search.time === "all",
            onGroup: (by) => Message.Grouped({ by }),
            onToggle: Message.Expanded({ section: "time" }),
          }),
        Comparisons(h, {
          period,
          section: tab === "turns" ? "models" : "tools",
          current,
          previous,
          order: route.search.sort ?? "duration",
          tools: route.search.tools === "all",
          models: route.search.models === "all",
          onSort: (by) => Message.Sorted({ by }),
          onToggle: (section) => Message.Expanded({ section }),
        }),
      ),
    );
  },
});

export const InsightsPage = InsightsView.pipe(
  Component.provide([
    ReadStored.layer,
    ReadOverview.layer,
    ReadInsights.layer,
    ReadSkills.layer,
    LiveProjects.layer,
    Today.layer,
  ]),
);
