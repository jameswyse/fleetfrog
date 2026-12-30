import { Equal, Layer, Schema, Struct } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { ToastProvider } from "effect/ui/kit";
import { Ellipsis } from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { MachineIcons } from "#/rpc/Hub.ts";
import { loadedValue } from "#/rpc/keepLoaded.ts";
import { agentNames } from "#/ui/agentNames.ts";
import { Button } from "#/ui/Button.ts";
import {
  changedMenu,
  ContextMenu,
  ContextMenuChange,
  type MenuSections,
  OpenContextMenu,
  type MenuArea,
  type MenuAction,
} from "#/ui/ContextMenu.ts";
import { Dialog } from "#/ui/Dialog.ts";
import { Icon } from "#/ui/Icon.ts";
import { paneLoadingMark } from "#/ui/Loading.ts";
import { Menu } from "#/ui/Menu.ts";
import { actionButton } from "#/ui/MenuItem.ts";
import { notice } from "#/ui/notice.ts";
import { plural } from "#/ui/plural.ts";
import { RelativeTime } from "#/ui/RelativeTime.ts";
import { ProjectProblem, ProjectSnapshot } from "@fleetfrog/protocol/projects";

import { withInlineCode } from "../markdown/withInlineCode.ts";
import { failureOf } from "../sessions/sessionFailure.ts";
import { instant } from "../sessions/sessionsView.ts";
import { addTo } from "./addTo.ts";
import {
  announcement,
  Change,
  ChangeProblem,
  problemEdit,
  problemOutcome,
} from "./changeProblem.ts";
import { chosenRow, revealChosen } from "./chosenRow.ts";
import { clientNames, ReadClients, type ClientNames } from "./clientNames.ts";
import { icon } from "./directoryIcons.ts";
import { subtle } from "./directoryModel.ts";
import { editAndDelete } from "./editAndDelete.ts";
import { ProblemDetails } from "./ProblemDetails.ts";
import { describeLoadFailure } from "./problemFields.ts";
import { ProblemForm } from "./ProblemForm.ts";
import { reporterName, problemOrigin, type ReporterNames } from "./problemOrigin.ts";
import { ReadProblems, problemsOf } from "./problemQueries.ts";
import { problemStatusBar } from "./problemStatusBar.ts";
import { ProblemUpdates } from "./ProblemUpdates.ts";

import type { ProjectId } from "@fleetfrog/protocol/domain/history";

import type { ProjectRoute } from "./projectSelection.ts";

const heading = Html.ref("Problems", "h3");
const addButton = Html.ref("Add problem", "button");
const problemRowRef = Html.ref("Problem", "li");
const editButton = Html.ref("Edit problem", "button");
const moreButton = Html.ref("More problem actions", "button");
const firstAction = Html.ref("First problem action", "button");
const problemChange = notice("problem-change");

const List = ProjectProblem.fields.status;
type List = typeof List.Type;

const Message = UiSchema.TaggedEnum({
  ChoseList: { list: List },
  ChangedList: {},
  Refreshed: {},
  ChangedMenu: { change: ContextMenuChange },
  More: { problem: Schema.NullOr(ProjectProblem.fields.problemId) },
  LostFocus: {},
  OpenedForm: { editing: Schema.NullOr(ProjectProblem) },
  Saved: { problemId: ProjectProblem.fields.problemId, announcement: Schema.String },
  RequestedMerge: { problemId: ProjectProblem.fields.problemId },
  ChoseDestination: { into: ProjectProblem.fields.problemId },
  RequestedDeletion: { problem: ProjectProblem },
  Cancelled: {},
  Submitted: problemEdit,
  Finished: problemOutcome,
});
type Message = typeof Message.Type;

const updateVersions = (problem: ProjectProblem) =>
  (problem.updates ?? []).map(({ updateId, version }) => ({ updateId, version }));

const deletionDetails = (problem: ProjectProblem) => ({
  updates: updateVersions(problem),
  details: Object.fromEntries(
    [problem, ...(problem.merged ?? [])].map(({ problemId, title, description, workaround }) => [
      problemId,
      { title, description, workaround },
    ]),
  ),
});

const closedAs = { fixed: "Fixed", dismissed: "Not worth fixing" } as const;
export const lists = { open: "Open", ...closedAs } satisfies Record<List, string>;

export const nothingListed = {
  open: "No open problems.",
  fixed: "No fixed problems.",
  dismissed: "No problems marked as not worth fixing.",
} satisfies Record<List, string>;

const showList = (route: ProjectRoute, list: List) =>
  Router.patchSearch(
    AppRoute,
    route,
    { status: list === "open" ? undefined : list, problem: undefined },
    { history: "push" },
  ).pipe(Command.asNoop);

interface RowState extends ReporterNames {
  readonly owner: string;
  readonly project: typeof ProjectId.Type;
  readonly saving: boolean;
  readonly amongClosed: boolean;
  readonly chosen: boolean;
  readonly canMerge: boolean;
  readonly more: boolean;
}

function problemChanges({ status, closing }: ProjectProblem, amongClosed: boolean) {
  if (status === "open") {
    return [
      { label: "Mark fixed", change: Change.Close({ as: "fixed" }) },
      { label: closedAs.dismissed, change: Change.Close({ as: "dismissed" }) },
    ];
  }

  return [
    {
      label: amongClosed ? "Reopen" : "Undo",
      change: closing && Change.Reopen({ closing: closing.recordId, from: status }),
    },
  ];
}

function problemActions(
  h: Html.H<Message>,
  problem: ProjectProblem,
  { saving, amongClosed }: RowState,
) {
  const { problemId, title, status } = problem;

  const buttons = problemChanges(problem, amongClosed).map(({ label, change: next }, index) => {
    const button = Button(h, {
      size: "compact",
      className: "@max-lg:min-h-11 @max-lg:px-2 @max-[20rem]:px-1 @max-[20rem]:whitespace-normal",
      disabled: saving || next === null,
      focusableWhenDisabled: true,
      ...(next && { onPress: Message.Submitted({ problemId, change: next }) }),
    })
      .attr("aria-label", `${label}: ${title}`)
      .children(label);

    return index === 0 ? button.key("first").ref(firstAction.at(problemId)) : button.key("dismiss");
  });

  return [
    status !== "open" &&
      !amongClosed &&
      h.span
        .key("status")
        .class(
          "inline-flex items-center gap-1 font-medium " +
            (status === "fixed" ? "text-clean" : "text-ink-muted"),
        )
        .children(status === "fixed" && icon(h, "done"), closedAs[status]),
    ...buttons,
  ];
}

export function closingLine<M>(
  h: Html.H<M>,
  { problemId, status, closing }: ProjectProblem,
  clients: ClientNames,
) {
  const line = h.p.attr("dir", "auto").class("mt-0.5 max-w-[95ch] text-ink-muted");

  if (status === "open" || closing === null) {
    return line.children(status === "open" ? "Reopened" : closedAs[status]);
  }

  const { closedAt, closedBy, note, reportedOrigin, source } = closing;
  const at = instant(closedAt);

  const author =
    closedBy === null
      ? "you"
      : source
        ? agentNames[source.tool]
        : reporterName(closedBy, clients, reportedOrigin);

  return line.children(
    `${closedAs[status]}, marked by ${author} `,
    at && RelativeTime(h, { key: `closed-${problemId}`, props: { at } }),
    note !== null && ": ",
    note !== null && withInlineCode(h, note),
  );
}

const problemMenuTarget = ({ problemId, closing, reports }: ProjectProblem) =>
  closing?.recordId ?? `${problemId}-${reports}`;

function lastReported(h: Html.H<Message>, key: string, reportedAt: string) {
  const at = instant(reportedAt);

  return at && RelativeTime(h, { key, props: { at } });
}

function manageProblem(
  h: Html.H<Message>,
  problem: ProjectProblem,
  canMerge: boolean,
  disabled: boolean,
): ReadonlyArray<MenuAction<Message>> {
  const actions = editAndDelete(h, {
    edit: Message.OpenedForm({ editing: problem }),
    remove: Message.RequestedDeletion({ problem }),
    disabled,
  });

  return canMerge
    ? [
        {
          kind: "action",
          label: "Merge into…",
          icon: icon(h, "merge"),
          disabled,
          opensDialog: true,
          onPick: Message.RequestedMerge({ problemId: problem.problemId }),
        },
        ...actions,
      ]
    : actions;
}

function problemRow(
  h: Html.H<Message>,
  problem: ProjectProblem,
  state: RowState,
  area: MenuArea<Message>,
) {
  const { problemId, title, cost, cameBack, reports } = problem;
  const origin = problem.kept ?? problem;
  const { machines, clients, project, saving, amongClosed, chosen } = state;
  const at = instant(problem.reportedAt);

  const lastSeen =
    at &&
    h.span.children(
      reports > 1 && "Last seen ",
      RelativeTime(h, { key: problemId, props: { at } }),
    );

  return h.li
    .ref(problemRowRef.at(problemId))
    .key(problemId)
    .attrs({ tabindex: "-1", "aria-current": chosen ? "true" : undefined })
    .class(chosenRow)
    .children(
      area(problemMenuTarget(problem))
        .class(
          "grid grid-cols-[minmax(0,1fr)] gap-x-4 px-4 py-3 wrap-anywhere max-xs:wrap-break-word @lg:grid-cols-[5rem_minmax(0,1fr)] @lg:px-5 @4xl:grid-cols-[5rem_minmax(0,1fr)_auto]",
        )
        .children(
          h.span
            .class("text-ink-muted tabular-nums @max-lg:mb-1 @lg:row-span-2")
            .children(
              plural(reports, "report"),
              problem.kept &&
                h.span
                  .class("block text-[0.8125rem] @max-lg:ms-3 @max-lg:inline")
                  .children(lastSeen),
            ),
          h.p
            .attr("dir", "auto")
            .class("max-w-[95ch] font-semibold")
            .children(withInlineCode(h, title)),
          h.div.class("@lg:col-start-2 @4xl:col-end-4").children(
            ProblemDetails(h, problem),
            problem.merged?.map((duplicate) =>
              h.div
                .key(duplicate.problemId)
                .class("my-2 border-s-2 border-line ps-3")
                .children(
                  h.div.class("flex flex-wrap items-center justify-between gap-x-5").children(
                    h.p.class("font-medium").children(withInlineCode(h, duplicate.title)),
                    Button(h, {
                      size: "compact",
                      tone: "quiet",
                      className: "-ms-2.5",
                      disabled: saving,
                      onPress: Message.Submitted({
                        problemId,
                        change: Change.Separate({ duplicate: duplicate.problemId }),
                      }),
                    })
                      .attr("aria-label", `Separate ${duplicate.title}`)
                      .children("Separate"),
                  ),
                  duplicate.status !== "open" && closingLine(h, duplicate, clients),
                  ProblemDetails(h, duplicate),
                  h.div
                    .class(
                      "mt-1 flex flex-wrap items-center gap-x-3 text-[0.8125rem] text-ink-muted",
                    )
                    .children(
                      `Includes ${plural(duplicate.reports, "report")}`,
                      problemOrigin(h, {
                        key: duplicate.problemId,
                        icons: state.icons,
                        source: duplicate.source,
                        reportedOrigin: duplicate.reportedOrigin,
                        client: duplicate.reportedBy,
                        clients,
                        machines,
                        project,
                      }),
                      duplicate.cost &&
                        h.span.attr("dir", "auto").children(`Cost: ${duplicate.cost}`),
                      lastReported(h, duplicate.problemId, duplicate.reportedAt),
                    ),
                ),
            ),
            amongClosed && closingLine(h, problem, clients),
            h.div
              .class(
                "mt-1 flex min-w-0 flex-wrap items-center gap-x-3 text-[0.8125rem] text-ink-muted",
              )
              .children(
                problemOrigin(h, {
                  key: problemId,
                  icons: state.icons,
                  source: origin.source,
                  reportedOrigin: origin.reportedOrigin,
                  client: origin.reportedBy,
                  clients,
                  machines,
                  project,
                }),
                cost !== null && h.span.attr("dir", "auto").children(`Cost: ${cost}`),
                !problem.kept && lastSeen,
                cameBack && h.span.class("text-changes").children("Came back after a fix"),
              ),
          ),
          ProblemUpdates(h, {
            key: problemId,
            props: {
              owner: state.owner,
              projectId: project,
              problem: problemId,
              title,
              updates: problem.updates ?? [],
              expanded: chosen,
              row: true,
            },
            slots: {
              actions: problemActions(h, problem, state),
              manage: [
                Menu(h, {
                  key: "more-" + problemId,
                  label: "More actions for " + title,
                  open: state.more,
                  triggerRef: moreButton.at(problemId),
                  onOpenChange: (open) => Message.More({ problem: open ? problemId : null }),
                  triggerClass: subtle + " size-11 @lg:hidden",
                  trigger: [Icon(h, Ellipsis, "size-4")],
                  content: state.more
                    ? manageProblem(h, problem, state.canMerge, saving).map((entry) =>
                        actionButton(h, entry).key(entry.label),
                      )
                    : [],
                }),
                h.span
                  .key("manage")
                  .class("hidden @lg:flex")
                  .children(
                    state.canMerge &&
                      h.button
                        .key("merge")
                        .class(subtle)
                        .attrs({
                          "aria-label": `Merge ${title}`,
                          title: "Merge into another problem",
                        })
                        .disabled(saving)
                        .on("click", Message.RequestedMerge({ problemId }))
                        .children(icon(h, "merge")),
                    h.button
                      .key("edit")
                      .ref(editButton.at(problemId))
                      .class(subtle)
                      .attrs({ "aria-label": `Edit ${title}`, title: "Edit problem" })
                      .disabled(saving)
                      .on("click", Message.OpenedForm({ editing: problem }))
                      .children(icon(h, "edit")),
                    h.button
                      .key("delete")
                      .class(subtle + " hover:text-danger")
                      .attrs({ "aria-label": `Delete ${title}`, title: "Delete problem" })
                      .disabled(saving)
                      .on("click", Message.RequestedDeletion({ problem }))
                      .children(icon(h, "trash")),
                  ),
              ],
            },
          }),
        ),
    );
}

function mergeDialog(
  h: Html.H<Message>,
  duplicate: ProjectProblem,
  problems: ReadonlyArray<ProjectProblem>,
  destination: ProjectProblem | undefined,
  saving: boolean,
) {
  return Dialog(h, {
    key: "merge-problems",
    title: "Merge duplicate problem",
    open: true,
    onClose: Message.Cancelled(),
    dismissible: !saving,
    returnFocus: !saving,
    content: [
      h.div.class("space-y-4 text-sm wrap-anywhere").children(
        h.p.class("font-semibold").children(duplicate.title),
        h.fieldset.class("min-w-0").children(
          h.legend.class("mb-2").children("Choose the problem to keep"),
          h.div
            .class(
              "max-h-[40dvh] divide-y divide-line overflow-y-auto overscroll-contain rounded-lg border border-line",
            )
            .children(
              problems.map(
                ({ problemId, title, reports, status }) =>
                  problemId !== duplicate.problemId &&
                  h.label
                    .key(problemId)
                    .class(
                      "flex cursor-pointer items-start gap-3 px-3 py-2 hover:bg-surface-raised has-checked:bg-accent-soft",
                    )
                    .children(
                      h.input
                        .attrs({ type: "radio", name: "destination" })
                        .class("mt-1 size-4 shrink-0 accent-accent")
                        .checked(problemId === destination?.problemId)
                        .disabled(saving)
                        .on("change", () => Message.ChoseDestination({ into: problemId })),
                      h.span.children(
                        title,
                        h.span
                          .class("block text-ink-muted")
                          .children(`${lists[status]} · ${plural(reports, "report")}`),
                      ),
                    ),
              ),
            ),
        ),
        h.p
          .class("text-ink-muted")
          .children(
            "The selected problem keeps its title and status. Reports, descriptions and workarounds stay together until you separate the problems.",
          ),
        h.div.class("flex flex-wrap justify-end gap-3").children(
          Button(h, { disabled: saving, onPress: Message.Cancelled() }).children("Cancel"),
          Button(h, {
            tone: "primary",
            disabled: saving || !destination,
            ...(destination && {
              onPress: Message.Submitted({
                problemId: duplicate.problemId,
                change: Change.Merge({ into: destination.problemId }),
              }),
            }),
          }).children("Merge problems"),
        ),
      ),
    ],
  });
}

export const ProjectProblems = Html.component({
  name: "ProjectProblems",
  props: Schema.Struct({
    ...problemsOf,
    machines: ProjectSnapshot.fields.machines,
    route: AppRoute.subset(["Project"]),
  }),
  model: Schema.Struct({
    menu: Schema.NullOr(OpenContextMenu),
    more: Schema.NullOr(ProjectProblem.fields.problemId),
    announcement: Schema.String,
    form: Schema.NullOr(
      Schema.Struct({ editing: Schema.NullOr(ProjectProblem), fromContextMenu: Schema.Boolean }),
    ),
    placed: Schema.Array(Schema.Struct({ problemId: ProjectProblem.fields.problemId, list: List })),
    deleting: Schema.NullOr(ProjectProblem),
    merging: Schema.NullOr(ProjectProblem.fields.problemId),
    into: Schema.NullOr(ProjectProblem.fields.problemId),
  }),
  message: Message,
  reads: { toasts: { provider: ToastProvider, optional: true } },
  queries: {
    icons: { query: MachineIcons, args: () => ({}) },
    problems: {
      query: ReadProblems,
      onChange: (result) => (AsyncResult.isSuccess(result) ? Message.Refreshed() : undefined),
      args: ({ props: { owner, projectId } }) => ({ owner, projectId }),
    },
    clients: { query: ReadClients, args: ({ props: { owner } }) => ({ owner }) },
  },
})
  .make({
    init: () => ({
      menu: null,
      more: null,
      announcement: "",
      form: null,
      placed: [],
      deleting: null,
      merging: null,
      into: null,
    }),
    onPropsChange: ({ route }, previous) =>
      route.search.status === previous.route.search.status &&
      route.search.problem === previous.route.search.problem
        ? undefined
        : Message.ChangedList(),
    update: {
      ChoseList: ($, { list }) => $.run(showList($.props.route, list)),
      ChangedList: ($) => $.evolve({ placed: [], menu: null, more: null }),
      Refreshed: ($) => {
        const { menu, deleting } = $.model;
        const problems = loadedValue($.queries.problems);

        if (deleting) {
          const current = problems?.find(({ problemId }) => problemId === deleting.problemId);

          if (!current || !Equal.equals(deletionDetails(current), deletionDetails(deleting))) {
            return $.evolve({ deleting: null, more: null }).run(
              HtmlCommand.focus(heading, () => Component.noop),
            );
          }
        }

        return menu && !problems?.some((problem) => problemMenuTarget(problem) === menu.target)
          ? $.evolve({ menu: null })
          : $.model;
      },
      More: ($, { problem }) =>
        $.model.form || $.model.merging || $.model.deleting ? $.model : $.evolve({ more: problem }),
      ChangedMenu: ($, { change }) => $.evolve({ menu: changedMenu(change) }),
      LostFocus: ($) => $.run(HtmlCommand.focus(heading, () => Component.noop)),
      OpenedForm: ($, { editing }) =>
        $.evolve({
          menu: null,
          form: { editing, fromContextMenu: $.model.menu !== null },
          announcement: "",
        }).send(ToastProvider, problemChange.cleared),
      Saved: ($, { problemId, announcement: said }) => {
        const added = $.model.form?.editing === null;

        const target = added ? addButton : ($.model.more ? moreButton : editButton).at(problemId);

        const onFocus = ({ found }: { found: boolean }) =>
          found ? Component.noop : Message.LostFocus();

        const saved = $.evolve({ form: null, more: null, announcement: said }).run(
          $.model.form?.fromContextMenu
            ? HtmlCommand.focus(problemRowRef.at(problemId), onFocus)
            : HtmlCommand.focus(target, onFocus),
        );

        return added ? saved.run(showList($.props.route, "open")) : saved;
      },
      RequestedMerge: ($, { problemId }) =>
        $.evolve({ menu: null, merging: problemId, into: null }).send(
          ToastProvider,
          problemChange.cleared,
        ),
      ChoseDestination: ($, { into }) => $.evolve({ into }),
      RequestedDeletion: ($, { problem }) =>
        $.evolve({ menu: null, deleting: problem }).send(ToastProvider, problemChange.cleared),
      Cancelled: ($) => {
        const closed = $.evolve({ deleting: null, merging: null, form: null, more: null });

        return $.model.more
          ? closed.run(
              HtmlCommand.focus(moreButton.at($.model.more), ({ found }) =>
                found ? Component.noop : Message.LostFocus(),
              ),
            )
          : closed;
      },
      Submitted: ($, { problemId, change: next }) => {
        const { owner, projectId } = $.props;
        const { placed } = $.model;

        const command = Command.map(
          ChangeProblem.make({ owner, projectId, problemId, change: next }),
          Message.Finished,
        );

        if (next._tag !== "Close" && next._tag !== "Reopen") {
          return $.evolve({ announcement: "" })
            .send(ToastProvider, problemChange.cleared)
            .run(command);
        }

        return $.evolve({
          announcement: "",
          placed: placed.some((row) => row.problemId === problemId)
            ? placed
            : [...placed, { problemId, list: next._tag === "Reopen" ? next.from : "open" }],
        })
          .send(ToastProvider, problemChange.cleared)
          .run(command)
          .run(HtmlCommand.focus(firstAction.at(problemId), () => Component.noop));
      },
      Finished: ($, { problemId, change: finished, error }) => {
        const settled =
          error === null
            ? $.evolve({ announcement: announcement(finished) })
            : $.send(ToastProvider, problemChange.failed(error));

        if (finished._tag === "Close" || finished._tag === "Reopen") {
          return settled;
        }

        const focusId = finished._tag === "Merge" && error === null ? finished.into : problemId;

        const closed = settled
          .evolve({ deleting: null, merging: null, more: null })
          .run(
            finished._tag === "Delete"
              ? HtmlCommand.focus(heading, () => Component.noop)
              : HtmlCommand.focus(firstAction.at(focusId), ({ found }) =>
                  found ? Component.noop : Message.LostFocus(),
                ),
          );

        return finished._tag === "Merge" && error === null
          ? closed.run(
              Router.patchSearch(
                AppRoute,
                $.props.route,
                { status: undefined, problem: finished.into },
                { history: "push" },
              ).pipe(Command.asNoop),
            )
          : closed;
      },
    },
    view: (h, model) => {
      const query = h.queries.problems;
      const problems = loadedValue(query) ?? [];
      const failed = describeLoadFailure(failureOf(query), "problems");
      const loading = AsyncResult.isInitial(query) || AsyncResult.isInitial(h.queries.clients);
      const clients = clientNames(h.queries.clients);
      const machines = new Map(h.props.machines.map(({ machineId, label }) => [machineId, label]));

      const listOf = ({ problemId, status }: ProjectProblem) =>
        model.placed.find((row) => row.problemId === problemId)?.list ?? status;

      const selected = model.deleting;
      const duplicate = problems.find(({ problemId }) => problemId === model.merging);
      const destination = problems.find(({ problemId }) => problemId === model.into);

      const deleting =
        selected !== null && h.isRunning(ChangeProblem, { problemId: selected.problemId });

      const { problem: chosenId, status } = h.props.route.search;

      const chosen = problems.find(
        ({ problemId, merged }) =>
          problemId === chosenId || merged?.some((item) => item.problemId === chosenId),
      );

      const list = status ?? (chosen === undefined ? "open" : listOf(chosen));
      const shown = problems.filter((problem) => listOf(problem) === list);

      const target = shown.find((problem) => problemMenuTarget(problem) === model.menu?.target);

      const saving = (problem: ProjectProblem) =>
        h.isRunning(ChangeProblem, { problemId: problem.problemId });

      const activeMenu = target ? model.menu : null;

      const sections: MenuSections<Message> = target
        ? [
            problemChanges(target, list !== "open").flatMap(({ label, change }) =>
              change === null
                ? []
                : [
                    {
                      kind: "action",
                      label,
                      icon: null,
                      disabled: saving(target),
                      onPick: Message.Submitted({
                        problemId: target.problemId,
                        change,
                      }),
                    },
                  ],
            ),
            manageProblem(h, target, problems.length > 1, saving(target)),
          ]
        : [];

      return h.section.class("@container space-y-2 text-sm").children(
        h.h3.ref(heading).attr("tabindex", "-1").class("sr-only scroll-mt-20").children("Problems"),
        problemStatusBar(h, {
          label: "Show problems",
          choices: Struct.keys(lists).map((selection) => ({
            selection,
            label: lists[selection],
            count:
              loadedValue(query) === null
                ? null
                : problems.filter((problem) => problem.status === selection).length,
          })),
          selection: list,
          onChoose: (selection) => Message.ChoseList({ list: selection ?? "open" }),
          add: addTo(h, {
            label: "Add problem",
            disabled: loading,
            onPress: Message.OpenedForm({ editing: null }),
          }).ref(addButton),
        }),
        loading
          ? paneLoadingMark(h, "Hub")
          : shown.length > 0
            ? ContextMenu(h, {
                key: "problems",
                label: target?.title ?? "Problem actions",
                open: activeMenu,
                onChange: (change) => Message.ChangedMenu({ change }),
                sections,
                view: (area) =>
                  h.ul
                    .onMount(revealChosen({}))
                    .class(
                      "divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface",
                    )
                    .children(
                      shown.map((problem) =>
                        problemRow(
                          h,
                          problem,
                          {
                            icons: loadedValue(h.queries.icons) ?? [],
                            machines,
                            clients,
                            owner: h.props.owner,
                            project: h.props.route.params.projectId,
                            saving: saving(problem),
                            amongClosed: list !== "open",
                            chosen: problem === chosen,
                            canMerge: problems.length > 1,
                            more:
                              model.more === problem.problemId &&
                              !model.form &&
                              !model.deleting &&
                              !model.merging,
                          },
                          area,
                        ),
                      ),
                    ),
              })
            : failed === null &&
              h.p
                .class("rounded-xl border border-dashed border-line px-5 py-4 text-ink-muted")
                .children(nothingListed[list]),
        h.p
          .attr("role", "status")
          .class(failed === null ? "sr-only" : "text-ink-muted")
          .children(failed ?? model.announcement),
        model.form &&
          ProblemForm(h, {
            key: model.form.editing?.problemId ?? "new",
            props: {
              owner: h.props.owner,
              projectId: h.props.projectId,
              editing: model.form.editing,
              latest:
                loadedValue(query) === null
                  ? model.form.editing
                  : (problems.find(
                      ({ problemId }) => problemId === model.form?.editing?.problemId,
                    ) ?? null),
            },
            onEmit: { Closed: () => Message.Cancelled(), Saved: Message.Saved },
          }),
        duplicate && mergeDialog(h, duplicate, problems, destination, saving(duplicate)),
        selected &&
          Dialog(h, {
            key: "delete-problem",
            title: "Delete problem?",
            open: true,
            onClose: Message.Cancelled(),
            dismissible: !deleting,
            returnFocus: !deleting,
            content: [
              h.div.class("space-y-4 text-sm").children(
                h.p.class("font-semibold wrap-anywhere").children(selected.title),
                selected.merged?.length
                  ? [
                      h.p.children(
                        "This permanently deletes the problem, the following merged problems and all their reports. Collected sessions stay intact.",
                      ),
                      h.ul
                        .class("list-disc ps-5 wrap-anywhere")
                        .children(
                          selected.merged.map(({ problemId, title }) =>
                            h.li.key(problemId).children(title),
                          ),
                        ),
                    ]
                  : h.p.children(
                      "This permanently deletes the problem and all its reports. Collected sessions stay intact.",
                    ),
                selected.updates?.length
                  ? [
                      h.p.class("font-medium").children("Updates to delete"),
                      h.ul
                        .class("list-disc ps-5 wrap-anywhere")
                        .children(
                          selected.updates.map(({ updateId, text }) =>
                            h.li.key(updateId).children(h.bdi.children(text)),
                          ),
                        ),
                    ]
                  : null,
                h.div.class("flex flex-wrap justify-end gap-3").children(
                  Button(h, { disabled: deleting, onPress: Message.Cancelled() }).children(
                    "Cancel",
                  ),
                  Button(h, {
                    disabled: deleting,
                    tone: "danger",
                    onPress: Message.Submitted({
                      problemId: selected.problemId,
                      change: Change.Delete({
                        updates: updateVersions(selected),
                        merged: selected.merged?.map((item) => item.problemId) ?? [],
                      }),
                    }),
                  }).children("Delete problem"),
                ),
              ),
            ],
          }),
      );
    },
  })
  .pipe(
    Component.provide(Layer.mergeAll(ReadProblems.layer, ReadClients.layer, ChangeProblem.layer)),
  );
