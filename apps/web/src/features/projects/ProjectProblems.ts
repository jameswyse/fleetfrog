import { Effect, Equal, Layer, Schema, Struct } from "effect";
import { SecureRandom } from "effect/crypto";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { ToastProvider } from "effect/ui/kit";

import { AppRoute } from "#/app/routes.ts";
import { MachineIcons } from "#/rpc/Hub.ts";
import { loadedValue } from "#/rpc/keepLoaded.ts";
import { OwnerClient } from "#/rpc/OwnerClient.ts";
import { Button } from "#/ui/Button.ts";
import {
  changedMenu,
  ContextMenu,
  ContextMenuChange,
  type MenuSections,
  OpenContextMenu,
  type MenuArea,
} from "#/ui/ContextMenu.ts";
import { Dialog } from "#/ui/Dialog.ts";
import { paneLoadingMark } from "#/ui/Loading.ts";
import { notice } from "#/ui/notice.ts";
import { plural } from "#/ui/plural.ts";
import { RelativeTime } from "#/ui/RelativeTime.ts";
import {
  ClosedAs,
  ProjectProblem,
  ProjectSnapshot,
  RecordTarget,
} from "@fleetfrog/protocol/projects";

import { withInlineCode } from "../markdown/withInlineCode.ts";
import { failureOf } from "../sessions/sessionFailure.ts";
import { instant } from "../sessions/sessionsView.ts";
import { addTo } from "./addTo.ts";
import { chosenRow, revealChosen } from "./chosenRow.ts";
import { clientNames, ReadClients, type ClientNames } from "./clientNames.ts";
import { icon } from "./directoryIcons.ts";
import { subtle } from "./directoryModel.ts";
import { ProblemForm } from "./ProblemForm.ts";
import { recordActions } from "./recordActions.ts";
import { recordChoices } from "./recordChoices.ts";
import { describeLoadFailure, refused } from "./recordFields.ts";
import { recorderName, recordOrigin, type RecorderNames } from "./recordOrigin.ts";
import { CountOpenProblems, ReadProblems, recordsOf } from "./recordQueries.ts";

import type { ProjectId } from "@fleetfrog/protocol/domain/history";

import type { ProjectRoute } from "./projectSelection.ts";

const heading = Html.ref("Problems", "h3");
const addButton = Html.ref("Add problem", "button");
const editButton = Html.ref("Edit problem", "button");
const firstAction = Html.ref("First problem action", "button");
const problemChange = notice("problem-change");

const Change = UiSchema.TaggedEnum({
  Close: { as: ClosedAs },
  Reopen: { closing: RecordTarget.fields.recordId, from: ClosedAs },
  Merge: { into: ProjectProblem.fields.problemId },
  Separate: { duplicate: ProjectProblem.fields.problemId },
  Delete: { merged: Schema.Array(ProjectProblem.fields.problemId) },
});
type Change = typeof Change.Type;

const problemEdit = { problemId: ProjectProblem.fields.problemId, change: Change };

const List = ProjectProblem.fields.status;
type List = typeof List.Type;

const Message = UiSchema.TaggedEnum({
  ChoseList: { list: List },
  ChangedList: {},
  Refreshed: {},
  ChangedMenu: { change: ContextMenuChange },
  LostFocus: {},
  OpenedForm: { editing: Schema.NullOr(ProjectProblem) },
  ClosedForm: {},
  Saved: { problemId: ProjectProblem.fields.problemId, announcement: Schema.String },
  RequestedMerge: { problemId: ProjectProblem.fields.problemId },
  ChoseDestination: { into: ProjectProblem.fields.problemId },
  RequestedDeletion: { problem: ProjectProblem },
  Cancelled: {},
  Submitted: problemEdit,
  Finished: {
    problemId: ProjectProblem.fields.problemId,
    change: Change,
    error: Schema.NullOr(Schema.String),
  },
});
type Message = typeof Message.Type;

const announcement = Change.match({
  Close: ({ as }) => (as === "fixed" ? "Marked as fixed." : "Marked as not worth fixing."),
  Reopen: () => "Problem reopened.",
  Merge: () => "Problems merged.",
  Separate: () => "Problem separated.",
  Delete: () => "Problem deleted.",
});

const deletionDetails = (problem: ProjectProblem) =>
  Object.fromEntries(
    [problem, ...(problem.merged ?? [])].map(({ problemId, title, workaround }) => [
      problemId,
      { title, workaround },
    ]),
  );

const changed = (problem: ProjectProblem, next: Change): ProjectProblem =>
  next._tag !== "Close" && next._tag !== "Reopen"
    ? problem
    : { ...problem, status: next._tag === "Close" ? next.as : "open", closing: null };

class ChangeProblem extends Command.Service<ChangeProblem>()("Projects/changeProblem", {
  args: { ...recordsOf, ...problemEdit },
  success: Message,
  group: ["problemId"],
  invalidates: ({ owner, projectId }) => [
    ReadProblems.entry({ owner, projectId }),
    CountOpenProblems.entry({ owner }),
  ],
  optimistic: ({ owner, projectId, problemId, change: next }) => [
    ReadProblems.patch({ owner, projectId }, (problems) =>
      problems.map((problem) =>
        problem.problemId === problemId ? changed(problem, next) : problem,
      ),
    ),
  ],
}) {
  static readonly layer = this.toLayer(
    Effect.map(OwnerClient, (api) => ({ owner, projectId, problemId, change: next }) => {
      const commandId = SecureRandom.uuidV4Unsafe();

      return api
        .write(owner, (connection) =>
          connection.request((client) => {
            return Change.match(next, {
              Close: ({ as }) =>
                client("CloseProblem", { projectId, commandId, problem: problemId, as }).pipe(
                  Effect.asVoid,
                ),
              Merge: ({ into }) =>
                client("MergeProblems", { projectId, problem: problemId, into }).pipe(
                  Effect.asVoid,
                ),
              Separate: ({ duplicate }) =>
                client("SeparateProblem", { projectId, problem: duplicate, into: problemId }).pipe(
                  Effect.asVoid,
                ),
              Reopen: ({ closing }) =>
                client("DeleteRecord", { projectId, recordId: closing }).pipe(Effect.asVoid),
              Delete: ({ merged }) =>
                client("DeleteRecord", { projectId, recordId: problemId, merged }).pipe(
                  Effect.asVoid,
                ),
            });
          }),
        )
        .pipe(
          Effect.match({
            onSuccess: () => Message.Finished({ problemId, change: next, error: null }),
            onFailure: (error) =>
              Message.Finished({
                problemId,
                change: next,
                error:
                  error._tag === "Denied"
                    ? refused
                    : error._tag === "Conflict"
                      ? "This problem changed. Review the latest list and try again."
                      : "Could not save the change. Check your connection and try again.",
              }),
          }),
        );
    }),
  );
}

const closedAs = { fixed: "Fixed", dismissed: "Not worth fixing" } as const;
const lists = { open: "Open", ...closedAs } satisfies Record<List, string>;

const nothingListed = {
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

interface RowState extends RecorderNames {
  readonly project: typeof ProjectId.Type;
  readonly saving: boolean;
  readonly amongClosed: boolean;
  readonly chosen: boolean;
  readonly canMerge: boolean;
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

function closingLine(
  h: Html.H<Message>,
  { problemId, status, closing }: ProjectProblem,
  clients: ClientNames,
) {
  const line = h.p.attr("dir", "auto").class("mt-0.5 max-w-[95ch] text-ink-muted");

  if (status === "open" || closing === null) {
    return line.children(status === "open" ? "Reopened" : closedAs[status]);
  }

  const { closedAt, closedBy, note } = closing;
  const at = instant(closedAt);

  return line.children(
    `${closedAs[status]}, marked by ${closedBy === null ? "you" : recorderName(closedBy, clients)} `,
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

function problemRow(
  h: Html.H<Message>,
  problem: ProjectProblem,
  state: RowState,
  area: MenuArea<Message>,
) {
  const { problemId, title, workaround, cost, cameBack, reports } = problem;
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
            workaround !== null &&
              h.p
                .attr("dir", "auto")
                .class("mt-0.5 max-w-[95ch] whitespace-pre-line text-ink-muted")
                .children("Workaround: ", withInlineCode(h, workaround)),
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
                  duplicate.workaround &&
                    h.p
                      .class("whitespace-pre-line text-ink-muted")
                      .children("Workaround: ", withInlineCode(h, duplicate.workaround)),
                  h.div
                    .class(
                      "mt-1 flex flex-wrap items-center gap-x-3 text-[0.8125rem] text-ink-muted",
                    )
                    .children(
                      `Includes ${plural(duplicate.reports, "report")}`,
                      duplicate.cost &&
                        h.span.attr("dir", "auto").children(`Cost: ${duplicate.cost}`),
                      recordOrigin(h, {
                        key: duplicate.problemId,
                        icons: state.icons,
                        source: duplicate.source,
                        client: duplicate.reportedBy,
                        clients,
                        machines,
                        project,
                      }),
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
                cost !== null && h.span.attr("dir", "auto").children(`Cost: ${cost}`),
                recordOrigin(h, {
                  key: problemId,
                  icons: state.icons,
                  source: origin.source,
                  client: origin.reportedBy,
                  clients,
                  machines,
                  project,
                }),
                !problem.kept && lastSeen,
                cameBack && h.span.class("text-changes").children("Came back after a fix"),
              ),
          ),
          h.div
            .class(
              "flex min-h-9 flex-wrap items-center justify-end gap-2 @max-4xl:mt-1 @max-lg:-me-2.5 @max-lg:gap-1.5 @max-[22rem]:me-0 @max-[22rem]:justify-start @lg:col-start-2 @4xl:col-start-3 @4xl:row-start-1 @4xl:-my-2 @4xl:self-start",
            )
            .children(
              problemActions(h, problem, state),
              h.span
                .key("manage")
                .class("flex")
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
            ),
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
            "The selected problem keeps its title and status. Reports and workarounds stay together until you separate the problems.",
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
    ...recordsOf,
    machines: ProjectSnapshot.fields.machines,
    route: AppRoute.subset(["Project"]),
  }),
  model: Schema.Struct({
    menu: Schema.NullOr(OpenContextMenu),
    announcement: Schema.String,
    form: Schema.NullOr(Schema.Struct({ editing: Schema.NullOr(ProjectProblem) })),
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
      ChangedList: ($) => $.evolve({ placed: [], menu: null }),
      Refreshed: ($) => {
        const { menu, deleting } = $.model;
        const problems = loadedValue($.queries.problems);

        if (deleting) {
          const current = problems?.find(({ problemId }) => problemId === deleting.problemId);

          if (!current || !Equal.equals(deletionDetails(current), deletionDetails(deleting))) {
            return $.evolve({ deleting: null }).run(
              HtmlCommand.focus(heading, () => Component.noop),
            );
          }
        }

        return menu && !problems?.some((problem) => problemMenuTarget(problem) === menu.target)
          ? $.evolve({ menu: null })
          : $.model;
      },
      ChangedMenu: ($, { change }) => $.evolve({ menu: changedMenu(change) }),
      LostFocus: ($) => $.run(HtmlCommand.focus(heading, () => Component.noop)),
      OpenedForm: ($, { editing }) =>
        $.evolve({ menu: null, form: { editing }, announcement: "" }).send(
          ToastProvider,
          problemChange.cleared,
        ),
      ClosedForm: ($) => $.evolve({ form: null }),
      Saved: ($, { problemId, announcement: said }) => {
        const added = $.model.form?.editing === null;

        const saved = $.evolve({ form: null, announcement: said }).run(
          HtmlCommand.focus(added ? addButton : editButton.at(problemId), ({ found }) =>
            found ? Component.noop : Message.LostFocus(),
          ),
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
      Cancelled: ($) => $.evolve({ deleting: null, merging: null }),
      Submitted: ($, { problemId, change: next }) => {
        const { owner, projectId } = $.props;
        const { placed } = $.model;
        const command = ChangeProblem.make({ owner, projectId, problemId, change: next });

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
          .evolve({ deleting: null, merging: null })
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
            problems.length > 1
              ? [
                  {
                    kind: "action",
                    label: "Merge into…",
                    icon: icon(h, "merge"),
                    disabled: saving(target),
                    opensDialog: true,
                    onPick: Message.RequestedMerge({ problemId: target.problemId }),
                  },
                ]
              : [],
            recordActions(h, {
              edit: Message.OpenedForm({ editing: target }),
              remove: Message.RequestedDeletion({ problem: target }),
              disabled: saving(target),
            }),
          ]
        : [];

      return h.section.class("@container space-y-2 text-sm").children(
        h.h3.ref(heading).attr("tabindex", "-1").class("sr-only scroll-mt-20").children("Problems"),
        recordChoices(h, {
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
                            project: h.props.route.params.projectId,
                            saving: saving(problem),
                            amongClosed: list !== "open",
                            chosen: problem === chosen,
                            canMerge: problems.length > 1,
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
            onEmit: { Closed: () => Message.ClosedForm(), Saved: Message.Saved },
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
