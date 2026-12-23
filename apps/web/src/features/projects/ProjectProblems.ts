import { Effect, Layer, Schema } from "effect";
import { SecureRandom } from "effect/crypto";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";

import { AppRoute } from "#/app/routes.ts";
import { loadedValue } from "#/rpc/keepLoaded.ts";
import { OwnerClient } from "#/rpc/OwnerClient.ts";
import { Button } from "#/ui/Button.ts";
import { Dialog } from "#/ui/Dialog.ts";
import { paneLoadingMark } from "#/ui/Loading.ts";
import { plural } from "#/ui/plural.ts";
import { RelativeTime } from "#/ui/RelativeTime.ts";
import { ProjectProblem, ProjectSnapshot, RecordTarget } from "@fleetfrog/protocol/projects";

import { withInlineCode } from "../markdown/withInlineCode.ts";
import { failureOf } from "../sessions/sessionFailure.ts";
import { instant } from "../sessions/sessionsView.ts";
import { chosenRow, revealChosen } from "./chosenRow.ts";
import { clientNames, ReadClients, type ClientNames } from "./clientNames.ts";
import { icon } from "./directoryIcons.ts";
import { action, subtle } from "./directoryModel.ts";
import { ProblemForm } from "./ProblemForm.ts";
import { describeLoadFailure, refused } from "./recordFields.ts";
import { recorderName, recordOrigin } from "./recordOrigin.ts";
import { ReadProblems, recordsOf } from "./recordQueries.ts";

const heading = Html.ref("Problems", "h3");
const toggle = Html.ref("Closed problems toggle", "button");
const addButton = Html.ref("Add problem", "button");
const editButton = Html.ref("Edit problem", "button");
const firstAction = Html.ref("First problem action", "button");

const Change = UiSchema.TaggedEnum({
  Close: { as: Schema.Literals(["fixed", "dismissed"]) },
  Reopen: { closing: RecordTarget.fields.recordId },
  Delete: {},
});
type Change = typeof Change.Type;

const change = { problemId: ProjectProblem.fields.problemId, change: Change };

const Message = UiSchema.TaggedEnum({
  ToggledClosed: { closed: Schema.Boolean },
  LostFocus: {},
  OpenedForm: { editing: Schema.NullOr(ProjectProblem) },
  ClosedForm: {},
  Saved: { problemId: ProjectProblem.fields.problemId, announcement: Schema.String },
  RequestedDeletion: { problemId: ProjectProblem.fields.problemId },
  Cancelled: {},
  Submitted: change,
  Finished: { change: Change, error: Schema.NullOr(Schema.String) },
});
type Message = typeof Message.Type;

const announcement = Change.match({
  Close: ({ as }) => (as === "fixed" ? "Marked as fixed." : "Marked as not worth fixing."),
  Reopen: () => "Problem reopened.",
  Delete: () => "Problem deleted.",
});

const changed = (problem: ProjectProblem, next: Change): ProjectProblem =>
  next._tag === "Delete"
    ? problem
    : { ...problem, status: next._tag === "Close" ? next.as : "open", closing: null };

class ChangeProblem extends Command.Service<ChangeProblem>()("Projects/changeProblem", {
  args: { ...recordsOf, ...change },
  success: Message,
  group: ["problemId"],
  invalidates: ({ owner, projectId }) => [ReadProblems.entry({ owner, projectId })],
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
          connection.request((client) =>
            next._tag === "Close"
              ? client("CloseProblem", { projectId, commandId, problem: problemId, as: next.as })
              : client("DeleteRecord", {
                  projectId,
                  recordId: next._tag === "Reopen" ? next.closing : problemId,
                }),
          ),
        )
        .pipe(
          Effect.match({
            onSuccess: () => Message.Finished({ change: next, error: null }),
            onFailure: (error) =>
              Message.Finished({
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

interface RowState {
  readonly machines: ReadonlyMap<string, string>;
  readonly clients: ClientNames;
  readonly saving: boolean;
  readonly amongClosed: boolean;
  readonly chosen: boolean;
}

function problemActions(
  h: Html.H<Message>,
  { problemId, title, status, closing }: ProjectProblem,
  { saving, amongClosed }: RowState,
) {
  const changeButton = (label: string, next: Change | null) =>
    Button(h, {
      size: "compact",
      disabled: saving || next === null,
      focusableWhenDisabled: true,
      ...(next && { onPress: Message.Submitted({ problemId, change: next }) }),
    })
      .attr("aria-label", `${label}: ${title}`)
      .children(label);

  if (status === "open") {
    return [
      changeButton("Mark fixed", Change.Close({ as: "fixed" }))
        .key("first")
        .ref(firstAction.at(problemId)),
      changeButton(closedAs.dismissed, Change.Close({ as: "dismissed" })).key("dismiss"),
    ];
  }

  return [
    !amongClosed &&
      h.span
        .key("status")
        .class(
          "inline-flex items-center gap-1 font-medium " +
            (status === "fixed" ? "text-clean" : "text-ink-muted"),
        )
        .children(status === "fixed" && icon(h, "done"), closedAs[status]),
    changeButton(
      amongClosed ? "Reopen" : "Undo",
      closing && Change.Reopen({ closing: closing.recordId }),
    )
      .key("first")
      .ref(firstAction.at(problemId)),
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

function problemRow(h: Html.H<Message>, problem: ProjectProblem, state: RowState) {
  const { problemId, title, workaround, cost, cameBack, reports, source } = problem;
  const { machines, clients, saving, amongClosed, chosen } = state;
  const lastSeen = instant(problem.reportedAt);

  return h.li
    .key(problemId)
    .attrs({ tabindex: "-1", "aria-current": chosen ? "true" : undefined })
    .class(
      chosenRow +
        " grid grid-cols-[minmax(0,1fr)] gap-x-4 px-4 py-3 wrap-anywhere sm:grid-cols-[5rem_minmax(0,1fr)] sm:px-5 min-[72rem]:grid-cols-[5rem_minmax(0,1fr)_auto]",
    )
    .children(
      h.span.class("text-ink-muted tabular-nums max-sm:mb-1").children(plural(reports, "report")),
      h.p
        .attr("dir", "auto")
        .class("max-w-[95ch] font-semibold")
        .children(withInlineCode(h, title)),
      h.div
        .class("sm:col-start-2 min-[72rem]:col-end-4")
        .children(
          h.p
            .attr("dir", "auto")
            .class("mt-0.5 max-w-[95ch] whitespace-pre-line text-ink-muted")
            .children("Workaround: ", withInlineCode(h, workaround)),
          amongClosed && closingLine(h, problem, clients),
          h.div
            .class("mt-1 flex min-w-0 flex-wrap items-center gap-x-3 text-[13px] text-ink-muted")
            .children(
              cost !== null && h.span.attr("dir", "auto").children(`Cost: ${cost}`),
              recordOrigin(h, { source, client: problem.reportedBy, clients, machines }),
              lastSeen &&
                h.span.children(
                  reports > 1 && "Last seen ",
                  RelativeTime(h, { key: problemId, props: { at: lastSeen } }),
                ),
              cameBack && h.span.class("text-changes").children("Came back after a fix"),
            ),
        ),
      h.div
        .class(
          "flex min-h-9 flex-wrap items-center justify-end gap-2 max-sm:-me-2.5 max-sm:gap-1.5 max-[24rem]:me-0 max-[24rem]:justify-start max-[72rem]:mt-1 sm:col-start-2 min-[72rem]:col-start-3 min-[72rem]:row-start-1 min-[72rem]:-my-2 min-[72rem]:self-start",
        )
        .children(
          problemActions(h, problem, state),
          h.span
            .key("manage")
            .class("flex")
            .children(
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
                .on("click", Message.RequestedDeletion({ problemId }))
                .children(icon(h, "trash")),
            ),
        ),
    );
}

export const ProjectProblems = Html.component({
  name: "ProjectProblems",
  props: Schema.Struct({
    ...recordsOf,
    machines: ProjectSnapshot.fields.machines,
    route: AppRoute.subset(["Project"]),
  }),
  model: Schema.Struct({
    announcement: Schema.String,
    form: Schema.NullOr(Schema.Struct({ editing: Schema.NullOr(ProjectProblem) })),
    placed: Schema.Array(
      Schema.Struct({ problemId: ProjectProblem.fields.problemId, amongClosed: Schema.Boolean }),
    ),
    deleting: Schema.NullOr(ProjectProblem.fields.problemId),
    error: Schema.NullOr(Schema.String),
  }),
  message: Message,
  queries: {
    problems: {
      query: ReadProblems,
      args: ({ props: { owner, projectId } }) => ({ owner, projectId }),
    },
    clients: { query: ReadClients, args: ({ props: { owner } }) => ({ owner }) },
  },
})
  .make({
    init: () => ({
      announcement: "",
      form: null,
      placed: [],
      deleting: null,
      error: null,
    }),
    update: {
      ToggledClosed: ($, { closed }) =>
        $.evolve({ placed: [] }).run(
          Router.patchSearch(
            AppRoute,
            $.props.route,
            { closed: closed || undefined, problem: undefined },
            { history: "push" },
          ).pipe(Command.asNoop),
          HtmlCommand.focus(toggle, ({ found }) => (found ? Component.noop : Message.LostFocus())),
        ),
      LostFocus: ($) => $.run(HtmlCommand.focus(heading, () => Component.noop)),
      OpenedForm: ($, { editing }) =>
        $.evolve({ form: { editing }, announcement: "", error: null }),
      ClosedForm: ($) => $.evolve({ form: null }),
      Saved: ($, { problemId, announcement: said }) => {
        const returnTo = $.model.form?.editing ? editButton.at(problemId) : addButton;

        return $.evolve({
          form: null,
          announcement: said,
        }).run(
          HtmlCommand.focus(returnTo, ({ found }) =>
            found ? Component.noop : Message.LostFocus(),
          ),
        );
      },
      RequestedDeletion: ($, { problemId }) => $.evolve({ deleting: problemId, error: null }),
      Cancelled: ($) => $.evolve({ deleting: null, error: null }),
      Submitted: ($, { problemId, change: next }) => {
        const { owner, projectId } = $.props;
        const { placed } = $.model;
        const command = ChangeProblem.make({ owner, projectId, problemId, change: next });

        if (next._tag === "Delete") {
          return $.evolve({ announcement: "", error: null }).run(command);
        }

        return $.evolve({
          announcement: "",
          error: null,
          placed: placed.some((row) => row.problemId === problemId)
            ? placed
            : [...placed, { problemId, amongClosed: next._tag === "Reopen" }],
        })
          .run(command)
          .run(HtmlCommand.focus(firstAction.at(problemId), () => Component.noop));
      },
      Finished: ($, { change: finished, error }) => {
        const settled = { announcement: error === null ? announcement(finished) : "", error };

        return finished._tag === "Delete"
          ? $.evolve({ ...settled, deleting: null }).run(
              HtmlCommand.focus(heading, () => Component.noop),
            )
          : $.evolve(settled);
      },
    },
    view: (h, model) => {
      const query = h.queries.problems;
      const problems = loadedValue(query) ?? [];
      const failed = model.error ?? describeLoadFailure(failureOf(query), "problems");
      const loading = AsyncResult.isInitial(query) || AsyncResult.isInitial(h.queries.clients);
      const clients = clientNames(h.queries.clients);
      const machines = new Map(h.props.machines.map(({ machineId, label }) => [machineId, label]));

      const isAmongClosed = ({ problemId, status }: ProjectProblem) =>
        model.placed.find((row) => row.problemId === problemId)?.amongClosed ?? status !== "open";

      const listed = problems.filter((problem) => !isAmongClosed(problem));
      const closed = problems.filter(isAmongClosed);
      const selected = problems.find(({ problemId }) => problemId === model.deleting);

      const deleting =
        selected !== undefined && h.isRunning(ChangeProblem, { problemId: selected.problemId });

      const { problem: chosen, closed: wanted } = h.props.route.search;
      const showsClosed = wanted ?? closed.some(({ problemId }) => problemId === chosen);

      const shown = showsClosed ? [...listed, ...closed] : listed;

      return h.section
        .attr("aria-busy", loading ? "true" : "false")
        .class("space-y-2 text-sm [&_button]:scroll-mt-48 lg:[&_button]:scroll-mt-20")
        .children(
          h.div.class("flex min-h-9 items-center justify-between gap-2").children(
            h.h3
              .ref(heading)
              .attr("tabindex", "-1")
              .class("scroll-mt-48 font-semibold lg:scroll-mt-20")
              .children("Problems"),
            h.div.class("flex items-center gap-1").children(
              (closed.length > 0 || listed.some(({ status }) => status !== "open")) &&
                h.button
                  .key("closed")
                  .ref(toggle)
                  .class(action)
                  .attr("aria-expanded", showsClosed ? "true" : "false")
                  .on("click", Message.ToggledClosed({ closed: !showsClosed }))
                  .children(showsClosed ? "Hide closed" : "Show closed"),
              !loading &&
                h.button
                  .key("add")
                  .ref(addButton)
                  .class(action)
                  .attr("aria-label", "Add problem")
                  .on("click", Message.OpenedForm({ editing: null }))
                  .children(icon(h, "plus"), "Add"),
            ),
          ),
          loading
            ? paneLoadingMark(h)
            : shown.length > 0
              ? h.ul
                  .onMount(revealChosen({}))
                  .class(
                    "divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface",
                  )
                  .children(
                    shown.map((problem) =>
                      problemRow(h, problem, {
                        machines,
                        clients,
                        saving: h.isRunning(ChangeProblem, { problemId: problem.problemId }),
                        amongClosed: isAmongClosed(problem),
                        chosen: problem.problemId === chosen,
                      }),
                    ),
                  )
              : failed === null &&
                h.p
                  .class("rounded-xl border border-dashed border-line px-5 py-4 text-ink-muted")
                  .children("No open problems."),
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
                  h.p.children(
                    "This permanently deletes the problem and every report of it. Collected sessions stay intact.",
                  ),
                  h.div.class("flex justify-end gap-3").children(
                    Button(h, { disabled: deleting, onPress: Message.Cancelled() }).children(
                      "Cancel",
                    ),
                    Button(h, {
                      disabled: deleting,
                      tone: "danger",
                      onPress: Message.Submitted({
                        problemId: selected.problemId,
                        change: Change.Delete(),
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
