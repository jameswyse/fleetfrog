import { Schema, Struct } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { AppRoute } from "#/app/routes.ts";
import { currentFleet, repositoryQuery } from "#/rpc/fleetQuery.ts";
import { loadedValue } from "#/rpc/keepLoaded.ts";
import { Button } from "#/ui/Button.ts";
import { clearsAppHeader } from "#/ui/clearsAppHeader.ts";
import { PanelLoading } from "#/ui/Loading.ts";
import { plural } from "#/ui/plural.ts";
import { RefreshNotice } from "#/ui/RefreshNotice.ts";
import { HistoryTool } from "@fleetfrog/protocol/domain/history";
import { previousPeriod } from "@fleetfrog/protocol/domain/insights";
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
import { describeDates, describeDays, groupName } from "../usage/usageLabels.ts";
import { chosenDays, defaultRange, groupKey, isSameScope } from "../usage/usageView.ts";
import { Comparisons } from "./Comparisons.ts";
import { ReadInsights, ReadSkills, refreshInsights } from "./readInsights.ts";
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
    insights: {
      query: ReadInsights,
      args: ({ props: { owner, route } }) => ({ owner, ...scopeOf(route) }),
    },
    skills: {
      query: ReadSkills,
      args: ({ props: { owner, route } }) => ({ owner, ...scopeOf(route) }),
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
    const { projects, insights, skills } = h.queries;
    const report = loadedValue(insights);
    const changing = report !== null && !isSameScope(scope, report.scope);
    const snapshot = AsyncResult.isSuccess(projects) ? projects.value : null;
    const fleet = currentFleet(h.queries.fleet);
    const names = { snapshot, fleet };

    const choices = {
      agent: HistoryTool.literals,
      model: report?.modelChoices ?? [],
      machine: [
        ...machinesWith(snapshot?.machines ?? [], "sessions").map(({ machineId }) => machineId),
        ...(report?.machines ?? []),
      ],
      repository: report?.repositories ?? [],
      project: [...(snapshot?.projects.map(({ projectId }) => projectId) ?? []), null],
    };

    const failed = AsyncResult.isFailure(insights);

    const fromReport = (problem: string) => ({
      loading: report === null && !failed,
      problem: report === null && failed ? problem : null,
    });

    const projectsLoading = AsyncResult.isInitial(projects);

    const fetched = {
      agent: null,
      model: fromReport("Unable to load models."),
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
    const total = report?.current.time.find((row) => row.by === "total");

    const page = h.div
      .class(
        `${clearsAppHeader} @container/page w-full space-y-4 px-4 py-5 text-sm sm:px-8 sm:py-6`,
      )
      .children(
        h.h1.attrs({ tabindex: "-1", autofocus: "" }).class("sr-only").children("Insights"),
        FilterBar(h, {
          key: "insights-filters",
          shown: true,
          filters,
          onClear: clear,
          actions: [],
          status: {
            text:
              report && total ? `${plural(total.count, "turn")} · ${describeDates(report)}` : null,
            hint: null,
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
        RefreshNotice(h, { subject: "insights", results: [insights, skills], onRetry: retry }),
      );

    if (!report) {
      return page.children(
        AsyncResult.isFailure(insights)
          ? LoadFailed(h, {
              key: "failure",
              props: { message: "Unable to load insights.", waiting: insights.waiting },
              onEmit: () => retry,
            })
          : PanelLoading(h, "Loading insights…", "min-h-64"),
      );
    }

    const { current, previous, uncounted } = report;
    const pending = uncounted > 0;
    const filtered = isFiltered(filters);
    const result = loadedValue(skills);

    const selected = result && isSameScope(result.scope, report.scope) ? result : null;

    const skillReport =
      selected?.from === report.from && selected.to === report.to ? selected : null;

    const datesDiffer = selected && !skillReport && !skills.waiting && !insights.waiting;

    const skillFailure = datesDiffer || AsyncResult.isFailure(skills);

    const problem = datesDiffer
      ? "Skills cover a different period. Refresh Insights."
      : "Unable to load skills.";

    const skillTable = skillReport
      ? Skills(h, {
          names,
          skills: skillReport.skills,
          order: route.search.skillSort ?? "characters",
          all: route.search.skills === "all",
          onSort: (by) => Message.SortedSkills({ by }),
          onToggle: Message.Expanded({ section: "skills" }),
        })
      : skillFailure
        ? LoadFailed(h, {
            key: "skill-failure",
            props: { message: problem, waiting: skills.waiting },
            onEmit: () => retry,
          })
        : !AsyncResult.isFailure(insights) && PanelLoading(h, "Loading skills…", "min-h-24");

    const empty = pending
      ? "Insights will appear as sessions are read."
      : filtered
        ? "No turns or tool calls match these filters."
        : "No turns or tool calls in this period. Try a longer date range.";

    return page.children(
      h.div
        .attr("aria-busy", changing ? "true" : undefined)
        .class("space-y-4 aria-busy:opacity-50")
        .children(
          pending &&
            h.p
              .attr("role", "status")
              .class("text-ink-muted")
              .children(
                `Still reading ${plural(uncounted, "session")} across both periods. Figures may change.`,
              ),
          report.incomplete &&
            h.p
              .class("text-ink-muted")
              .children(
                "Some sessions have incomplete activity. Times and results may be missing.",
              ),
          !total && current.tools.length === 0 && !skillReport?.skills.length && !skillFailure
            ? h.div
                .class("flex flex-col items-center gap-3 py-16 text-center text-ink-muted")
                .children(
                  h.p.children(empty),
                  filtered && Button(h, { onPress: clear }).children("Clear filters"),
                )
            : [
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
                  current,
                  previous,
                  order: route.search.sort ?? "duration",
                  tools: route.search.tools === "all",
                  models: route.search.models === "all",
                  onSort: (by) => Message.Sorted({ by }),
                  onToggle: (section) => Message.Expanded({ section }),
                }),
                skillTable,
                h.details
                  .class("text-ink-muted")
                  .children(
                    h.summary
                      .class("w-fit cursor-pointer py-2 font-medium text-ink")
                      .children("How these numbers work"),
                    h.div
                      .class("max-w-prose space-y-2 pb-4")
                      .children(
                        h.p.children(
                          "Time adds up turns across agents, including subagents. Parallel calls count once within a turn. Other time includes model responses and waits that sessions don’t separate. Turns with incomplete timing stay out of the split.",
                        ),
                        h.p.children(
                          "Tool times exclude background calls. They add parallel calls separately and can include waiting for approval. A search with no matches can report a failure. Providers split commands differently.",
                        ),
                        h.p.children(
                          "Skills count successful reads and recognised activations. For Codex scripts, the skill name in the output must match a folder in the script. Claude Code sizes and slash command loads are recorded from agent version 1.3.0. Earlier sizes stay unknown. Grok Build’s file reads lack text sizes. Grok Build and DeepSeek don’t record compactions. Unknown repeats have no reliable compaction history.",
                        ),
                        h.p.children(
                          "Model time is the median for finished turns, including tools. Failures use known outcomes only. Cost averages prompts with complete usage and known API prices for a single model.",
                        ),
                        h.p.children(
                          `Changes compare with ${describeDays(previousPeriod(report))}. Rates and comparisons need at least 10 observations. Failure changes are in percentage points (pp). Links open the largest contributor to a time total, the latest failure or the most expensive prompt.`,
                        ),
                      ),
                  ),
              ],
        ),
    );
  },
});

export const InsightsPage = InsightsView.pipe(
  Component.provide([ReadInsights.layer, ReadSkills.layer, LiveProjects.layer, Today.layer]),
);
