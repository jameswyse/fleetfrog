import { Equal, Record, Schema, Struct } from "effect";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { Html, HtmlCommand, HtmlSubscription } from "effect/ui/html";
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Check,
  ChevronDown,
  ChevronRight,
  Ellipsis,
  GitMerge,
  Undo2,
  X,
} from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { MachineIcons } from "#/rpc/Hub.ts";
import { loadedValue } from "#/rpc/keepLoaded.ts";
import { Button } from "#/ui/Button.ts";
import { Icon } from "#/ui/Icon.ts";
import { paneLoadingMark } from "#/ui/Loading.ts";
import { plural } from "#/ui/plural.ts";
import { ProjectLabel } from "#/ui/ProjectLabel.ts";
import { RelativeTime } from "#/ui/RelativeTime.ts";
import { rowHighlight } from "#/ui/rowHighlight.ts";
import { SearchBox } from "#/ui/SearchBox.ts";
import { Select } from "#/ui/Select.ts";
import { ProblemSort, ProjectProblem } from "@fleetfrog/protocol/projects";

import { withInlineCode } from "../markdown/withInlineCode.ts";
import { failureOf } from "../sessions/sessionFailure.ts";
import { instant } from "../sessions/sessionsView.ts";
import {
  announcement,
  Change,
  ChangeProblem,
  problemEdit,
  problemOutcome,
} from "./changeProblem.ts";
import { clientNames, ReadClients } from "./clientNames.ts";
import { Snapshot } from "./directoryModel.ts";
import { ProblemDetails } from "./ProblemDetails.ts";
import { describeLoadFailure } from "./problemFields.ts";
import { problemOrigin } from "./problemOrigin.ts";
import { ReadProblems, ReadRankedProblems, problemsOf } from "./problemQueries.ts";
import { ProblemUpdates, UpdateDraft } from "./ProblemUpdates.ts";
import { projectTitle } from "./projectLabels.ts";
import { closingLine, lists, nothingListed } from "./ProjectProblems.ts";
import { OverviewRoute } from "./projectSelection.ts";

import type { RankedProblems } from "@fleetfrog/protocol/projects";

const batch = 100;
const sorts = { most: "Most reported", least: "Fewest reports", latest: "Last reported" };
const searchRef = Html.ref("Problem search", "input");
const heading = Html.ref("Problems found", "h2");
const mergeSearch = Html.ref("Search merge targets", "input");
const mergeButton = Html.ref("Merge into", "button");
const undoButton = Html.ref("Undo problem change", "button");
const target = { projectId: problemsOf.projectId, problemId: ProjectProblem.fields.problemId };
const submission = { ...problemEdit, projectId: problemsOf.projectId };

const Message = UiSchema.TaggedEnum({
  Filtered: {
    patch: Schema.Struct({
      q: Schema.optional(Schema.String),
      project: Schema.optional(Schema.String),
      status: Schema.optional(ProjectProblem.fields.status),
      sort: Schema.optional(ProblemSort),
    }),
  },
  RequestedSearch: {},
  Reset: {},
  ShowedMore: {},
  Toggled: target,
  DraftChanged: { problemId: target.problemId, draft: Schema.NullOr(UpdateDraft) },
  StartedMerge: {},
  SearchedTargets: { value: Schema.String },
  CancelledMerge: {},
  ChoseDestination: { into: Schema.String },
  Submitted: submission,
  Finished: { ...problemOutcome, projectId: problemsOf.projectId },
});
type Message = typeof Message.Type;
type Problem = typeof RankedProblems.fields.problems.value.Type;

const grid =
  "grid items-center gap-x-4 px-4 grid-cols-[minmax(0,1fr)_auto] lg:grid-cols-[minmax(0,1fr)_11rem_5rem_8rem_9rem]";

const collapsed = { expanded: null, merging: false, into: "", term: "" } as const;
const initial = { limit: batch, ...collapsed };

function toolbar(h: Html.H<Message>, names: ReadonlyMap<string, string>, route: OverviewRoute) {
  const { project = "", status = "open", q = "", sort = "most" } = route.search;
  const projects = [...names].toSorted((a, b) => a[1].localeCompare(b[1]));

  const filter = (patch: Extract<Message, { _tag: "Filtered" }>["patch"]) =>
    Message.Filtered({ patch });

  return h.div.class("flex flex-wrap items-center gap-2").children(
    SearchBox(h, {
      inputRef: searchRef,
      label: "Search problems",
      placeholder: "Search problems",
      value: q,
      className: "h-11 w-full md:h-9 md:me-auto md:max-w-sm md:flex-1",
      onSearch: (value) => filter({ q: value || undefined }),
      onClear: filter({ q: undefined }),
    }),
    Select(h, {
      tone: "soft",
      className: "max-w-full max-md:min-w-28 max-md:flex-1 md:max-w-60 max-md:[&_select]:min-h-11",
      element: h.select
        .attr("aria-label", "Project")
        .value(project)
        .on("change", ({ value }) => filter({ project: value || undefined })),
      children: [
        h.option.attr("value", "").children("All projects"),
        ...projects.map(([id, name]) => h.option.key(id).attr("value", id).children(name)),
      ],
    }),
    Select(h, {
      tone: "soft",
      className:
        "max-w-full max-md:[&_select]:min-h-11 " +
        (status === "dismissed" ? "" : "max-md:w-24 max-xs:w-20"),
      element: h.select
        .attr("aria-label", "Status")
        .value(status)
        .on("change", ({ value }) =>
          filter({ status: ProjectProblem.fields.status.literals.find((s) => s === value) }),
        ),
      children: Struct.keys(lists).map((s) => h.option.key(s).attr("value", s).children(lists[s])),
    }),
    h.div.class("relative isolate max-md:ms-auto").children(
      Icon(h, ArrowUpDown, "pointer-events-none absolute inset-0 z-10 m-auto md:hidden"),
      Select(h, {
        tone: "soft",
        className:
          "max-md:w-11 max-md:[&_select]:px-0 max-md:[&_select]:min-h-11 max-md:[&_select]:text-transparent max-md:[&_option]:text-ink max-md:[&_svg]:hidden",
        element: h.select
          .attr("aria-label", "Sort by")
          .value(sort)
          .on("change", ({ value }) =>
            filter({ sort: ProblemSort.literals.find((s) => s === value) }),
          ),
        children: ProblemSort.literals.map((s) =>
          h.option.key(s).attr("value", s).children(sorts[s]),
        ),
      }),
    ),
  );
}

function mergeChoices(
  h: Html.H<Message>,
  row: Problem,
  project: { readonly name: string; readonly icon: string | null },
  others: ReadonlyArray<ProjectProblem> | undefined,
  failure: string | null,
  term: string,
  into: string,
  busy: boolean,
) {
  const match = term.trim().toLowerCase();

  const matches = (problem: ProjectProblem) =>
    problem.title.toLowerCase().includes(match) ||
    problem.description?.toLowerCase().includes(match) ||
    problem.workaround?.toLowerCase().includes(match);

  const choices = others?.filter((p) => matches(p) || p.merged?.some(matches));

  const keep = choices?.find((p) => p.problemId === into);

  const empty = others?.length
    ? "No matching open problems."
    : "No other open problems in this project.";

  return h.fieldset.class("mt-3 min-w-0 max-w-2xl space-y-2").children(
    h.legend
      .class("font-medium")
      .children(
        "Choose the problem to keep in ",
        ProjectLabel(h, "merge-" + row.problemId, project),
      ),
    SearchBox(h, {
      inputRef: mergeSearch,
      className: "w-full h-11 md:h-9",
      label: "Search open problems",
      placeholder: "Search open problems",
      value: term,
      shortcut: false,
      onSearch: (value) => Message.SearchedTargets({ value }),
      onClear: Message.SearchedTargets({ value: "" }),
      onEscape: Message.CancelledMerge(),
    }),
    failure,
    !failure && !choices && paneLoadingMark(h, "Hub"),
    !failure && choices?.length === 0 && h.p.attr("role", "status").children(empty),
    !failure &&
      choices &&
      choices.length > 0 &&
      h.div
        .class(
          "max-h-64 divide-y divide-line overflow-y-auto overscroll-contain rounded-lg border border-line",
        )
        .children(
          choices.map((p) =>
            h.label
              .key(p.problemId)
              .class(
                "flex cursor-pointer items-start gap-3 px-3 py-2 has-checked:bg-accent-soft hover:bg-surface-raised",
              )
              .children(
                h.input
                  .attrs({ type: "radio", name: "destination" })
                  .class("mt-1 size-4 shrink-0 accent-accent")
                  .checked(p.problemId === into)
                  .disabled(busy)
                  .on("change", () => Message.ChoseDestination({ into: p.problemId })),
                h.span.children(
                  withInlineCode(h, p.title),
                  h.span
                    .class("block text-ink-muted")
                    .children(
                      plural(p.reports, "report"),
                      p.workaround && " · ",
                      p.workaround && withInlineCode(h, p.workaround),
                    ),
                ),
              ),
          ),
        ),
    keep &&
      h.p
        .class("text-ink-muted")
        .children(
          plural(keep.reports + row.reports, "report") + " together. Both IDs will still work.",
        ),
    h.div.class("flex gap-2").children(
      Button(h, {
        tone: "primary",
        disabled: busy || !keep,
        onPress: Message.Submitted({
          projectId: row.projectId,
          problemId: row.problemId,
          change: Change.Merge({ into, expectedOpenGroupSize: 1 + (row.merged?.length ?? 0) }),
        }),
      }).children("Merge problems"),
      Button(h, { disabled: busy, onPress: Message.CancelledMerge() }).children("Cancel"),
    ),
  );
}

export const ProblemsOverview = Html.component({
  name: "ProblemsOverview",
  props: Schema.Struct({ owner: Schema.String, snapshot: Snapshot, route: OverviewRoute }),
  model: Schema.Struct({
    limit: Schema.Int,
    expanded: Schema.NullOr(Schema.Struct(target)),
    drafts: Schema.Record(Schema.String, UpdateDraft),
    merging: Schema.Boolean,
    term: Schema.String,
    into: Schema.String,
    feedback: Schema.String,
    undo: Schema.NullOr(Schema.Struct(submission)),
    error: Schema.NullOr(Schema.String),
  }),
  message: Message,
  queries: {
    ranked: {
      query: ReadRankedProblems,
      debounce: "150 millis",
      args: ({ props: { owner, route }, model }) => {
        const { project, status, q, sort } = route.search;

        return {
          owner,
          query: {
            limit: model.limit,
            status: status ?? ("open" as const),
            ...(project && { projectId: project }),
            ...(q && { search: q }),
            ...(sort && { sort }),
          },
        };
      },
    },
    related: {
      query: ReadProblems,
      args: ({ props: { owner }, model }) =>
        model.expanded ? { owner, projectId: model.expanded.projectId } : undefined,
    },
    icons: { query: MachineIcons, args: ({ model }) => (model.expanded ? {} : undefined) },
    clients: {
      query: ReadClients,
      args: ({ props: { owner }, model }) => (model.expanded ? { owner } : undefined),
    },
  },
})
  .make({
    init: ($) =>
      $.set({ ...initial, drafts: {}, feedback: "", undo: null, error: null }).run(
        HtmlCommand.focus(heading, () => Component.noop),
      ),
    onPropsChange: ({ route }, previous) =>
      Equal.equals(route.search, previous.route.search) ? undefined : Message.Reset(),
    subscriptions: () => [
      HtmlSubscription.shortcuts([{ key: "/", message: Message.RequestedSearch() }]),
    ],
    update: {
      Filtered: ($, { patch }) =>
        $.run(Router.patchSearch(AppRoute, $.props.route, patch).pipe(Command.asNoop)),
      RequestedSearch: ($) =>
        $.run(
          HtmlCommand.focus(searchRef, () => Component.noop),
          HtmlCommand.select(searchRef, () => Component.noop),
        ),
      Reset: ($) => $.evolve(initial),
      ShowedMore: ($) => $.evolve({ limit: $.model.limit + batch }),
      DraftChanged: ($, { problemId, draft }) =>
        $.evolve({
          drafts: (drafts) =>
            draft ? { ...drafts, [problemId]: draft } : Record.remove(drafts, problemId),
        }),
      Toggled: ($, { problemId, projectId }) =>
        $.evolve({
          ...collapsed,
          expanded:
            $.model.expanded?.problemId === problemId && $.model.expanded.projectId === projectId
              ? null
              : { problemId, projectId },
        }),
      StartedMerge: ($) =>
        $.evolve({ merging: true }).run(HtmlCommand.focus(mergeSearch, () => Component.noop)),
      SearchedTargets: ($, { value }) => $.evolve({ term: value, into: "" }),
      CancelledMerge: ($) =>
        $.evolve({ merging: false, into: "", term: "" }).run(
          HtmlCommand.focus(mergeButton, () => Component.noop),
        ),
      ChoseDestination: ($, { into }) => $.evolve({ into }),
      Submitted: ($, { problemId, projectId, change }) => {
        const { expanded } = $.model;
        const submitting = $.evolve({ error: null, undo: null, feedback: "" });

        const next =
          expanded && (expanded.problemId !== problemId || expanded.projectId !== projectId)
            ? submitting.run(HtmlCommand.focus(heading, () => Component.noop))
            : submitting;

        return next.run(
          Command.map(
            ChangeProblem.make({ owner: $.props.owner, projectId, problemId, change }),
            (result) => Message.Finished({ ...result, projectId }),
          ),
        );
      },
      Finished: ($, { problemId, projectId, closing, change, error }) => {
        if (error) {
          return $.evolve({ error });
        }

        const undo =
          change._tag === "Close" && closing
            ? { projectId, problemId, change: Change.Reopen({ closing, from: change.as }) }
            : change._tag === "Merge" && change.expectedOpenGroupSize === 1
              ? {
                  projectId,
                  problemId: change.into,
                  change: Change.Separate({ duplicate: problemId }),
                }
              : null;

        const finished = $.evolve({ feedback: announcement(change), undo });
        const { expanded } = $.model;

        if (expanded && (expanded.problemId !== problemId || expanded.projectId !== projectId)) {
          return finished;
        }

        return finished
          .evolve(collapsed)
          .run(
            undo
              ? HtmlCommand.focus(undoButton, () => Component.noop)
              : HtmlCommand.focus(heading, () => Component.noop),
          );
      },
    },
    view: (h, model) => {
      const { snapshot, route } = h.props;
      const { status = "open", sort = "most", project, q } = route.search;
      const query = h.queries.ranked;
      const loaded = loadedValue(query);

      const result =
        loaded &&
        loaded.query.status === status &&
        loaded.query.projectId === project &&
        loaded.query.search === (q || undefined) &&
        (loaded.query.sort ?? "most") === sort
          ? loaded
          : null;

      const error = describeLoadFailure(failureOf(query), "problems");
      const busy = h.isRunning(ChangeProblem);
      const count = result ? result.problems.length + result.more : 0;

      const distinct =
        result && result.more === 0 ? new Set(result.problems.map((p) => p.projectId)).size : 0;

      const names = new Map(snapshot.projects.map((p) => [p.projectId, projectTitle(snapshot, p)]));
      const appearances = new Map(snapshot.directory.appearances.map((p) => [p.projectId, p.icon]));

      const chooseSort = (value: typeof ProblemSort.Type) =>
        Message.Filtered({ patch: { sort: value } });

      const clients = clientNames(h.queries.clients);
      const machines = new Map(snapshot.machines.map((m) => [m.machineId, m.label]));

      const row = (problem: Problem) => {
        const { projectId, problemId, title, reports, reportedAt, closing, projectName } = problem;

        const rowProject = {
          name: names.get(projectId) ?? projectName,
          icon: appearances.get(projectId) ?? null,
        };

        const expanded =
          model.expanded?.problemId === problemId && model.expanded.projectId === projectId;

        const toggle = Message.Toggled({ projectId, problemId });

        const submit = (change: typeof Change.Type) =>
          Message.Submitted({ projectId, problemId, change });

        const at = instant(reportedAt);

        const last =
          at && RelativeTime(h, { key: "mobile-" + projectId + problemId, props: { at } });

        const updates = expanded
          ? loadedValue(h.queries.related)?.find((p) => p.problemId === problemId)?.updates
          : undefined;

        const missingUpdates =
          (problem.updateCount ?? 0) > (problem.updates?.length ?? 0) && !updates;

        const related =
          expanded && model.merging
            ? loadedValue(h.queries.related)?.filter(
                (p) => p.problemId !== problemId && p.status === "open",
              )
            : undefined;

        const mainAction =
          problem.status === "open"
            ? Change.Close({ as: "fixed" })
            : closing && Change.Reopen({ closing: closing.recordId, from: problem.status });

        const action =
          mainAction &&
          Button(h, {
            tone: expanded ? "primary" : "quiet",
            size: expanded ? "regular" : "compact",
            disabled: busy,
            onPress: submit(mainAction),
          })
            .attr("aria-label", (closing ? "Reopen: " : "Mark fixed: ") + title)
            .children(Icon(h, closing ? Undo2 : Check), closing ? "Reopen" : "Mark fixed");

        return h.li
          .key(projectId + problemId)
          .class("wrap-anywhere", expanded ? "bg-fill pt-2.5 pb-4" : "py-2.5 " + rowHighlight)
          .children(
            h.div.class(grid).children(
              h.button
                .attrs({ "aria-expanded": expanded ? "true" : "false" })
                .on("click", toggle)
                .class(
                  "flex min-h-9 items-center gap-2 text-start font-semibold hover:text-accent-text",
                )
                .children(
                  Icon(h, expanded ? ChevronDown : ChevronRight, "text-ink-muted max-lg:hidden"),
                  h.span.children(
                    withInlineCode(h, title),
                    problem.updateCount
                      ? h.span
                          .class(
                            "ms-2 inline-block text-[0.8125rem] font-normal text-ink-muted max-lg:hidden",
                          )
                          .children(plural(problem.updateCount, "update"))
                      : null,
                  ),
                ),
              h.a
                .attr(
                  "href",
                  AppRoute.Project.href({
                    params: { projectId },
                    search: {
                      tab: "problems",
                      problem: problemId,
                      ...(problem.status !== "open" && { status: problem.status }),
                    },
                  }),
                )
                .class(
                  "flex min-w-0 flex-wrap items-center gap-x-2 hover:text-accent-text hover:underline max-lg:col-span-2 max-lg:row-start-2 max-lg:text-[0.8125rem] max-lg:text-ink-muted",
                )
                .children(
                  h.span
                    .class("truncate")
                    .children(ProjectLabel(h, projectId + problemId, rowProject)),
                  h.span
                    .class("text-ink-muted lg:hidden")
                    .children(
                      "· ",
                      plural(reports, "report"),
                      problem.updateCount ? " · " + plural(problem.updateCount, "update") : null,
                      " · ",
                      last,
                    ),
                ),
              h.span
                .class("text-end font-semibold tabular-nums max-lg:hidden")
                .children(String(reports)),
              h.span
                .class("text-[0.8125rem] text-ink-muted max-lg:hidden")
                .children(
                  at && RelativeTime(h, { key: "date-" + projectId + problemId, props: { at } }),
                ),
              h.div.class("flex items-center justify-end gap-1").children(
                !expanded && h.div.class("max-lg:hidden").children(action),
                h.button
                  .attrs({
                    "aria-label": (expanded ? "Close " : "Actions for ") + title,
                    "aria-expanded": expanded ? "true" : "false",
                  })
                  .on("click", toggle)
                  .class(
                    "grid size-9 place-items-center rounded-md text-ink-muted hover:bg-fill-hover max-lg:size-11",
                  )
                  .children(Icon(h, expanded ? X : Ellipsis)),
              ),
            ),
            expanded &&
              h.div.class("mt-1 space-y-2 px-4 lg:ps-10").children(
                ProblemDetails(h, problem),
                problem.merged?.map((d) =>
                  h.div
                    .key(d.problemId)
                    .class("border-s-2 border-line ps-3")
                    .children(h.p.children(withInlineCode(h, d.title)), ProblemDetails(h, d)),
                ),
                closing && closingLine(h, problem, clients),
                h.div
                  .class("flex flex-wrap items-center gap-x-3 text-[0.8125rem] text-ink-muted")
                  .children(
                    problemOrigin(h, {
                      key: projectId + problemId,
                      icons: loadedValue(h.queries.icons) ?? [],
                      source: problem.source,
                      reportedOrigin: problem.reportedOrigin,
                      client: problem.reportedBy,
                      project: projectId,
                      clients,
                      machines,
                    }),
                    problem.cost && h.span.attr("dir", "auto").children(problem.cost),
                    problem.cameBack &&
                      h.span.class("text-changes").children("Came back after a fix"),
                  ),
                !model.merging &&
                  (missingUpdates
                    ? h.p
                        .attr("role", "status")
                        .class("text-ink-muted")
                        .children(
                          describeLoadFailure(failureOf(h.queries.related), "updates") ??
                            "Loading updates…",
                        )
                    : ProblemUpdates(h, {
                        key: problemId,
                        props: {
                          owner: h.props.owner,
                          projectId,
                          problem: problemId,
                          title,
                          expanded: true,
                          row: false,
                          draft: model.drafts[problemId],
                          updates: updates ?? problem.updates ?? [],
                        },
                        slots: { actions: [], manage: [] },
                        onEmit: ({ draft }) => Message.DraftChanged({ problemId, draft }),
                      })),
                model.merging
                  ? mergeChoices(
                      h,
                      problem,
                      rowProject,
                      related,
                      describeLoadFailure(failureOf(h.queries.related), "problems"),
                      model.term,
                      model.into,
                      busy,
                    )
                  : h.div.class("flex flex-wrap items-center gap-2").children(
                      action,
                      problem.status === "open" && [
                        Button(h, { disabled: busy, onPress: Message.StartedMerge() })
                          .ref(mergeButton)
                          .children(Icon(h, GitMerge), "Merge into…"),
                        Button(h, {
                          tone: "quiet",
                          disabled: busy,
                          onPress: submit(Change.Close({ as: "dismissed" })),
                        }).children(lists.dismissed),
                      ],
                    ),
              ),
          );
      };

      return h.section.class("space-y-4 text-sm").children(
        h.h2.ref(heading).attr("tabindex", "-1").class("sr-only scroll-mt-20").children("Problems"),
        toolbar(h, names, route),
        h.span
          .class("sr-only")
          .attr("role", "status")
          .children(result && plural(count, "problem") + " found"),
        h.div.class(model.feedback ? "flex items-center gap-2" : "sr-only").children(
          h.span.attr("role", "status").children(model.feedback),
          model.undo &&
            Button(h, { tone: "quiet", onPress: Message.Submitted(model.undo) })
              .ref(undoButton)
              .children("Undo"),
        ),
        (error || model.error) &&
          h.p
            .attr("role", "alert")
            .class("text-danger")
            .children(error ?? model.error),
        !result && !error && paneLoadingMark(h, "Hub"),
        result &&
          count === 0 &&
          h.div
            .class(
              "flex flex-wrap items-center gap-3 rounded-xl border border-dashed border-line px-5 py-4 text-ink-muted",
            )
            .children(
              q || project
                ? status === "open"
                  ? "No matching open problems."
                  : "No matching problems."
                : nothingListed[status],
              q || project
                ? Button(h, {
                    tone: "quiet",
                    onPress: Message.Filtered({
                      patch: { project: undefined, q: undefined },
                    }),
                  }).children("Clear filters")
                : Button(h, {
                    tone: "quiet",
                    onPress: Message.Filtered({
                      patch: { status: status === "open" ? "fixed" : "open" },
                    }),
                  }).children(status === "open" ? "Show fixed problems" : "Show open problems"),
            ),
        result &&
          count > 0 &&
          h.div.class("overflow-hidden rounded-xl border border-line bg-surface").children(
            h.div.class(grid, "min-h-11 section-heading text-[0.8125rem] font-semibold").children(
              h.div
                .class("text-sm")
                .children(
                  plural(count, "problem"),
                  distinct > 1 &&
                    h.span
                      .class("ms-2 font-normal text-ink-muted")
                      .children("in " + plural(distinct, "project")),
                ),
              h.span.class("max-lg:hidden").children("Project"),
              h.button
                .class("flex min-h-9 items-center justify-end gap-1")
                .on("click", chooseSort(sort === "most" ? "least" : "most"))
                .children(
                  "Reports",
                  sort !== "latest" && Icon(h, sort === "most" ? ArrowDown : ArrowUp),
                ),
              h.button
                .class("flex min-h-9 items-center gap-1 max-lg:hidden")
                .on("click", chooseSort("latest"))
                .children("Last reported", sort === "latest" && Icon(h, ArrowDown)),
              h.span(),
            ),
            h.ul.children(result.problems.map(row)),
          ),
        result &&
          result.more > 0 &&
          Button(h, { onPress: Message.ShowedMore() }).children(
            "Show more (",
            String(result.more),
            " left)",
          ),
      );
    },
  })
  .pipe(
    Component.provide([
      ReadRankedProblems.layer,
      ReadClients.layer,
      ReadProblems.layer,
      ChangeProblem.layer,
    ]),
  );
