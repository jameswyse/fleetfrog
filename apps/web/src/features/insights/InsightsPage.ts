import { Option, Schema, Struct } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { AppRoute, insightNames } from "#/app/routes.ts";
import { isFinal } from "#/rpc/clientFailure.ts";
import { currentFleet, repositoryQuery } from "#/rpc/fleetQuery.ts";
import { loadedValue, type LoadResult } from "#/rpc/keepLoaded.ts";
import { Button } from "#/ui/Button.ts";
import { clearsAppHeader } from "#/ui/clearsAppHeader.ts";
import { PanelLoading } from "#/ui/Loading.ts";
import { PageTabs } from "#/ui/PageTabs.ts";
import { plural } from "#/ui/plural.ts";
import { RefreshNotice } from "#/ui/RefreshNotice.ts";
import { HistoryTool } from "@fleetfrog/protocol/domain/history";
import { InsightSection, previousPeriod } from "@fleetfrog/protocol/domain/insights";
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
import { describeDays, describeUnpriced, groupName } from "../usage/usageLabels.ts";
import { chosenDays, defaultRange, groupKey, isSameScope } from "../usage/usageView.ts";
import { Comparisons } from "./Comparisons.ts";
import { InsightTotals } from "./InsightTotals.ts";
import { ReadOverview, ReadInsights, ReadSkills, refreshInsights } from "./readInsights.ts";
import { ReportPreview, skillFindings, toolFindings, turnFindings } from "./ReportPreview.ts";
import { Skills } from "./Skills.ts";
import { TurnTimes } from "./TurnTimes.ts";

const InsightsRoute = AppRoute.subset(["Insights"]);
type InsightsRoute = typeof InsightsRoute.Type;
const Field = Schema.Literals(["agent", "model", "project", "repository", "machine"]);

const Message = UiSchema.TaggedEnum({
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
  model: Schema.Null,
  message: Message,
  queries: {
    fleet: repositoryQuery,
    projects: { query: LiveProjects, args: ({ props: { owner } }) => ({ owner }) },
    day: { query: Today, args: () => ({}) },
    overview: {
      query: ReadOverview,
      args: ({ props: { owner, route } }) =>
        route.search.tab ? undefined : { owner, ...scopeOf(route) },
    },
    tools: {
      query: ReadInsights,
      args: ({ props: { owner, route } }) =>
        route.search.tab ? undefined : { owner, section: "tools" as const, ...scopeOf(route) },
    },
    insights: {
      query: ReadInsights,
      args: ({ props: { owner, route } }) => ({
        owner,
        section: route.search.tab ?? "turns",
        ...scopeOf(route),
      }),
    },
    skills: {
      query: ReadSkills,
      args: ({ props: { owner, route } }) =>
        !route.search.tab || route.search.tab === "skills"
          ? { owner, ...scopeOf(route) }
          : undefined,
    },
  },
}).make({
  init: () => null,
  update: {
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
  view: (h) => {
    const { route } = h.props;
    const scope = scopeOf(route);
    const { tab } = route.search;
    const { projects, insights, skills, tools, overview } = h.queries;
    const reads: readonly LoadResult[] = [overview, insights, tools, skills];
    const refused = reads.some((read) => Option.exists(AsyncResult.error(read), isFinal));
    const report = refused ? null : loadedValue(insights);
    const totals = refused ? null : loadedValue(overview);
    const calls = refused ? null : loadedValue(tools);
    const result = refused ? null : loadedValue(skills);
    const primary = tab ? report : totals;
    const changing = primary !== null && !isSameScope(scope, primary.scope);
    const selected = primary?.scope ?? scope;

    const samePeriod = (value: NonNullable<typeof primary> | NonNullable<typeof result>) =>
      isSameScope(selected, value.scope) &&
      (!primary || (value.from === primary.from && value.to === primary.to));

    const matching = report && samePeriod(report) ? report : null;
    const toolsReport = calls && samePeriod(calls) ? calls : null;
    const facets = changing ? null : matching;
    const toolFacets = changing ? null : toolsReport;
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
      { source: facets, failed },
      ...(!tab
        ? [
            { source: toolFacets, failed: toolsFailed },
            { source: changing ? null : totals, failed: AsyncResult.isFailure(overview) },
          ]
        : []),
    ];

    const choices = {
      agent: HistoryTool.literals,
      model: models.flatMap(({ source }) => source?.modelChoices ?? []),
      machine: [
        ...machinesWith(snapshot?.machines ?? [], "sessions").map(({ machineId }) => machineId),
        ...(facets?.machines ?? []),
      ],
      repository: facets?.repositories ?? [],
      project: [...(snapshot?.projects.map(({ projectId }) => projectId) ?? []), null],
    };

    const fromReport = (problem: string) => ({
      loading: facets === null && !failed,
      problem: facets === null && failed ? problem : null,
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
      totals && scope.repository === undefined && scope.model === undefined && !changing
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

    const comparison =
      primary && `${describeDays(primary)} vs ${describeDays(previousPeriod(primary))}`;

    const title = tab ? insightNames[tab] : "Insights";

    const page = h.div
      .class(
        `${clearsAppHeader} @container/page w-full space-y-4 px-4 py-5 text-sm sm:px-8 sm:py-6`,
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
            text: comparison,
            hint: comparison,
            note: null,
            searching: false,
            outdated: changing,
          },
          search: null,
          period: usagePeriodFilter<typeof Message.Type>({
            range: scope.range,
            days: chosenDays(route.search),
            today: loadedValue(h.queries.day)?.today ?? null,
            onRange: (range) => Message.ChoseRange({ range }),
            onDays: (days) => Message.ChoseDays(days),
          }),
        }),
        h.div
          .class(
            "flex border-b border-line @max-[21rem]/page:[&_nav]:-mx-1 @max-[21rem]/page:[&_nav]:text-[0.8125rem] @max-[21rem]/page:[&_nav]:gap-0 @max-[21rem]/page:[&_nav_a]:px-1 @max-[21rem]/page:[&_nav_a]:after:inset-x-1",
          )
          .children(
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
            }),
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

    const uncounted = Math.max(primary?.uncounted ?? 0, matching?.uncounted ?? 0);

    const pending = uncounted > 0;
    const filtered = isFiltered(filters);
    const skillReport = result && samePeriod(result) ? result : null;

    const datesDiffer =
      result && !skillReport && !skills.waiting && !insights.waiting && !overview.waiting;

    const skillFailure = Boolean(datesDiffer) || AsyncResult.isFailure(skills);

    const content = h.div
      .attr("aria-busy", changing ? "true" : undefined)
      .class(tab ? "space-y-4 aria-busy:opacity-50" : "aria-busy:opacity-50");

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

    const notice = h.div
      .attr("role", "status")
      .class(
        tab
          ? "space-y-1 text-ink-muted empty:hidden"
          : "flex min-h-9 flex-wrap items-center gap-x-4 py-2 text-ink-muted @max-[21rem]/page:min-h-14",
      )
      .children(
        pending &&
          h.p.children(
            `Still reading ${plural(uncounted, "session")} across both periods. Figures may change.`,
          ),
        noResults &&
          !pending &&
          h.p.children(
            filtered
              ? "No results match these filters."
              : "No activity in this period. Try a longer date range.",
          ),
        matching?.incomplete &&
          h.p.children("Some sessions have incomplete activity. Times and results may be missing."),
        totals?.incomplete && h.p.children("Some Claude Code usage may be missing."),
        totals &&
          totals.current.unpriced > 0 &&
          h.p.children(describeUnpriced(totals.current.unpriced)),
      );

    if (!tab) {
      const turns = matching;

      const retryPreviews =
        (failed && !turns) || (toolsFailed && !toolsReport) || (skillFailure && !skillReport);

      return page.children(
        content.children(
          !totals && AsyncResult.isFailure(overview)
            ? failure("overview-failure", "Unable to load totals.", overview.waiting)
            : InsightTotals(h, {
                report: totals,
                calls: toolsReport,
                callsFailed: toolsFailed,
                usage,
                sessions,
                trends: scope.from && scope.to ? scope.from !== scope.to : scope.range !== "today",
              }),
          notice,
          h.div.class("grid gap-4 @min-[48rem]/page:grid-cols-3").children(
            ReportPreview(h, {
              label: insightNames.turns,
              href: href("turns"),
              findings: turns && turnFindings(turns),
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
                skillReport && (skillReport.skills.length > 0 || (!changing && !skillFailure))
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
      );
    }

    if (!report) {
      return page.children(
        failed
          ? failure("failure", "Unable to load insights.", insights.waiting)
          : PanelLoading(h, "Loading insights…", "min-h-64"),
      );
    }

    if (tab === "skills") {
      if (!skillReport) {
        const message = datesDiffer
          ? "Skills cover a different period. Refresh Insights."
          : "Unable to load skills.";

        return page.children(
          content.children(
            notice,
            skillFailure
              ? failure("skill-failure", message, skills.waiting)
              : PanelLoading(h, "Loading skills…", "min-h-64"),
          ),
        );
      }

      return page.children(
        content.children(
          notice,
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

    const { current, previous } = report;

    if (!current.tools.length && !current.models.length && !current.time.length) {
      return page.children(
        content.children(
          notice,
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
        notice,
        tab === "turns" &&
          TurnTimes(h, {
            names,
            time: current.time,
            previous: previous.time,
            comparison: describeDays(previousPeriod(report)),
            by: route.search.by ?? "project",
            all: route.search.time === "all",
            onGroup: (by) => Message.Grouped({ by }),
            onToggle: Message.Expanded({ section: "time" }),
          }),
        Comparisons(h, {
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
    ReadOverview.layer,
    ReadInsights.layer,
    ReadSkills.layer,
    LiveProjects.layer,
    Today.layer,
  ]),
);
