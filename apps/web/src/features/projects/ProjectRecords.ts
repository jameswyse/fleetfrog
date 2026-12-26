import { Layer, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { FileText } from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { loadedValue } from "#/rpc/keepLoaded.ts";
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
import { Icon } from "#/ui/Icon.ts";
import { paneLoadingMark } from "#/ui/Loading.ts";
import { plural } from "#/ui/plural.ts";
import { RelativeTime } from "#/ui/RelativeTime.ts";
import { ProjectRecord, ProjectSnapshot, RecordTarget } from "@fleetfrog/protocol/projects";

import { versionLabel } from "../library/libraryLabels.ts";
import { withInlineCode } from "../markdown/withInlineCode.ts";
import { failureOf } from "../sessions/sessionFailure.ts";
import { instant } from "../sessions/sessionsView.ts";
import { addTo } from "./addTo.ts";
import { ChangeRecord, recordChange, RecordOutcome } from "./changeRecord.ts";
import { chosenRow, revealChosen } from "./chosenRow.ts";
import { clientNames, ReadClients } from "./clientNames.ts";
import { icon } from "./directoryIcons.ts";
import { subtle } from "./directoryModel.ts";
import { recordActions } from "./recordActions.ts";
import { recordChoices } from "./recordChoices.ts";
import { describeLoadFailure } from "./recordFields.ts";
import { RecordForm } from "./RecordForm.ts";
import { recordOrigin } from "./recordOrigin.ts";
import { ReadRecords, recordsOf } from "./recordQueries.ts";
import { recordVersions } from "./recordVersions.ts";

import type { ProjectRoute } from "./projectSelection.ts";

const heading = Html.ref("Records", "h3");
const addButton = Html.ref("Add record", "button");
const editButton = Html.ref("Edit record", "button");

const Kind = ProjectRecord.fields.kind;
type Kind = typeof Kind.Type;

const kinds = [
  { selection: null, label: "All" },
  { selection: "decision", label: "Decisions" },
  { selection: "result", label: "Results" },
] as const;

const nothingListed = {
  all: "No decisions or results yet.",
  decision: "No decisions yet.",
  result: "No results yet.",
} satisfies Record<Kind | "all", string>;

const showKind = (route: ProjectRoute, kind: Kind | null) =>
  Router.patchSearch(
    AppRoute,
    route,
    { kind: kind ?? undefined, record: undefined },
    { history: "push" },
  ).pipe(Command.asNoop);

const Message = UiSchema.TaggedEnum({
  ChoseKind: { kind: Schema.NullOr(Kind) },
  ChangedMenu: { change: ContextMenuChange },
  ToggledEarlier: { recordId: Schema.NullOr(RecordTarget.fields.recordId) },
  OpenedForm: { editing: Schema.NullOr(ProjectRecord) },
  ClosedForm: {},
  Saved: { recordId: RecordTarget.fields.recordId, announcement: Schema.String },
  LostRow: {},
  RequestedDeletion: { recordId: RecordTarget.fields.recordId },
  Cancelled: {},
  Submitted: recordChange,
  Finished: { outcome: RecordOutcome },
});

export const ProjectRecords = Html.component({
  name: "ProjectRecords",
  props: Schema.Struct({
    ...recordsOf,
    machines: ProjectSnapshot.fields.machines,
    route: AppRoute.subset(["Project"]),
  }),
  model: Schema.Struct({
    menu: Schema.NullOr(OpenContextMenu),
    announcement: Schema.String,
    form: Schema.NullOr(Schema.Struct({ editing: Schema.NullOr(ProjectRecord) })),
    deleting: Schema.NullOr(Schema.String),
    error: Schema.NullOr(Schema.String),
  }),
  message: Message,
  queries: {
    records: {
      query: ReadRecords,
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
      deleting: null,
      error: null,
    }),
    update: {
      ChoseKind: ($, { kind }) => $.run(showKind($.props.route, kind)),
      ChangedMenu: ($, { change }) => $.evolve({ menu: changedMenu(change) }),
      ToggledEarlier: ($, { recordId }) =>
        $.run(
          Router.patchSearch(
            AppRoute,
            $.props.route,
            { record: recordId ?? undefined },
            { history: "push" },
          ).pipe(Command.asNoop),
        ),
      OpenedForm: ($, { editing }) =>
        $.evolve({ menu: null, form: { editing }, announcement: "", error: null }),
      ClosedForm: ($) => $.evolve({ form: null }),
      Saved: ($, { recordId, announcement }) => {
        const added = $.model.form?.editing === null;

        const saved = $.evolve({ form: null, announcement }).run(
          HtmlCommand.focus(added ? addButton : editButton.at(recordId), ({ found }) =>
            found ? Component.noop : Message.LostRow(),
          ),
        );

        return added ? saved.run(showKind($.props.route, null)) : saved;
      },
      LostRow: ($) => $.run(HtmlCommand.focus(heading, () => Component.noop)),
      RequestedDeletion: ($, { recordId }) =>
        $.evolve({ menu: null, deleting: recordId, error: null }),
      Cancelled: ($) => $.evolve({ deleting: null, error: null }),
      Submitted: ($, { operation, recordId }) =>
        $.evolve({ form: null, announcement: "", error: null }).run(
          Command.map(
            ChangeRecord.make({
              operation,
              recordId,
              owner: $.props.owner,
              projectId: $.props.projectId,
            }),
            (outcome) => Message.Finished({ outcome }),
          ),
        ),
      Finished: ($, { outcome }) =>
        $.evolve({ ...outcome, deleting: null }).run(
          HtmlCommand.focus(heading, () => Component.noop),
        ),
    },
    view: (h, { menu, form, deleting, error, announcement }) => {
      const query = h.queries.records;
      const loading = AsyncResult.isInitial(query) || AsyncResult.isInitial(h.queries.clients);
      const records = loading ? [] : (loadedValue(query) ?? []);
      const clients = clientNames(h.queries.clients);
      const problem = error ?? describeLoadFailure(failureOf(query), "records");
      const machines = new Map(h.props.machines.map(({ machineId, label }) => [machineId, label]));
      const pending = h.isRunning(ChangeRecord);
      const { current, earlierThan, latestOf } = recordVersions(records);
      const { projectId: project } = h.props.route.params;
      const { record: named, kind: chosenKind = null } = h.props.route.search;
      const chosen = named === undefined ? null : latestOf(named);

      const shown = current.filter(({ kind }) => chosenKind === null || kind === chosenKind);

      const selected = records.find((r) => r.recordId === deleting);

      const restore = selected?.replacedBy === null && earlierThan(selected)[0];

      const says = ({ title, explanation, library }: ProjectRecord, className: string) => [
        h.p.attr("dir", "auto").class(className).children(withInlineCode(h, title)),
        explanation &&
          h.p
            .attr("dir", "auto")
            .class("mt-0.5 max-w-[85ch] whitespace-pre-line text-ink-muted")
            .children(withInlineCode(h, explanation)),
        library &&
          h.a
            .attr(
              "href",
              AppRoute.LibraryVersion.href({
                params: { item: library.item, version: library.version },
                search: { project },
              }),
            )
            .class(
              "mt-1 flex w-fit max-w-full items-center gap-1.5 leading-6 text-accent-text hover:underline",
            )
            .children(
              Icon(h, FileText, "size-4 shrink-0"),
              h.span.attr("dir", "auto").class("truncate").children(library.title),
              h.span.class("shrink-0").children(versionLabel(library.version)),
            ),
      ];

      const origin = ({ recordId, source, recordedBy, recordedAt }: ProjectRecord) => {
        const at = instant(recordedAt);

        return [
          ...recordOrigin(h, { source, client: recordedBy, clients, machines, project }),
          at && RelativeTime(h, { key: recordId, props: { at } }),
        ];
      };

      const details = h.div.class(
        "mt-1 flex min-w-0 flex-wrap items-center gap-x-3 text-[0.8125rem] text-ink-muted",
      );

      const confirmed = h.span
        .class("inline-flex items-center gap-1 font-medium text-clean")
        .children(icon(h, "done"), "Confirmed by you");

      const deleteButton = ({ recordId, title }: ProjectRecord) =>
        h.button
          .class(subtle + " hover:text-danger")
          .attrs({ "aria-label": `Delete ${title}`, title: "Delete" })
          .disabled(pending)
          .on("click", Message.RequestedDeletion({ recordId }))
          .children(icon(h, "trash"));

      const row = (record: ProjectRecord, area: MenuArea<typeof Message.Type>) => {
        const { recordId, title, kind, confirmedAt } = record;
        const earlier = earlierThan(record);
        const versions = plural(earlier.length, "earlier version");
        const open = chosen?.recordId === recordId;

        return h.li
          .key(recordId)
          .attrs({ tabindex: "-1", "aria-current": open ? "true" : undefined })
          .class(chosenRow)
          .children(
            area(recordId)
              .class(
                "grid items-center gap-x-4 gap-y-1 px-4 py-3 @lg:px-5 @3xl:grid-cols-[5rem_minmax(0,1fr)_auto]",
              )
              .children(
                h.span
                  .class("self-start text-ink-muted @max-3xl:col-start-1 @max-3xl:row-start-1")
                  .children(kind === "result" ? "Result" : "Decision"),
                h.div.class("min-w-0 wrap-anywhere max-xs:wrap-break-word").children(
                  says(record, "font-semibold"),
                  details.children(
                    origin(record),
                    earlier.length > 0 &&
                      h.button
                        .class("min-h-6 text-accent-text hover:underline")
                        .attrs({
                          "aria-expanded": open ? "true" : "false",
                          "aria-label": `${versions} of ${title}`,
                        })
                        .on("click", Message.ToggledEarlier({ recordId: open ? null : recordId }))
                        .children(versions),
                  ),
                ),
                h.div
                  .class(
                    "flex min-h-9 items-center gap-2 self-start text-ink-muted @max-3xl:-me-2.5 @max-3xl:justify-between @3xl:-my-2" +
                      (kind === "decision"
                        ? " @max-3xl:col-start-1 @max-3xl:row-start-1 @max-3xl:-my-2 @max-3xl:justify-self-end"
                        : ""),
                  )
                  .children(
                    kind === "result" &&
                      (confirmedAt
                        ? confirmed
                        : h.span.class("inline-flex items-center gap-3").children(
                            "Claimed",
                            Button(h, {
                              disabled: pending,
                              onPress: Message.Submitted({ recordId, operation: "ConfirmRecord" }),
                            })
                              .attr("aria-label", `Confirm ${title}`)
                              .children("Confirm"),
                          )),
                    h.span.class("ml-auto flex").children(
                      h.button
                        .ref(editButton.at(recordId))
                        .class(subtle)
                        .attrs({ "aria-label": `Edit ${title}`, title: "Edit" })
                        .disabled(pending)
                        .on("click", Message.OpenedForm({ editing: record }))
                        .children(icon(h, "edit")),
                      deleteButton(record),
                    ),
                  ),
              ),
            open &&
              earlier.length > 0 &&
              h.ol
                .attr("aria-label", `Earlier versions of ${title}`)
                .class(
                  "mx-4 mb-3 space-y-3 border-s-2 border-line ps-3 wrap-anywhere @lg:mx-5 @3xl:ms-29",
                )
                .children(
                  earlier.map((before) =>
                    h.li
                      .key(before.recordId)
                      .class("flex items-start justify-between gap-3 max-xs:flex-wrap")
                      .children(
                        h.div
                          .class("min-w-0 max-xs:basis-full")
                          .children(
                            says(before, "text-ink-muted"),
                            details.children(before.confirmedAt && confirmed, origin(before)),
                          ),
                        h.span.class("-my-2").children(deleteButton(before)),
                      ),
                  ),
                ),
          );
      };

      const target = shown.find(({ recordId }) => recordId === menu?.target);

      const sections: MenuSections<typeof Message.Type> = target
        ? [
            target.kind === "result" && !target.confirmedAt
              ? [
                  {
                    kind: "action",
                    label: "Confirm",
                    icon: icon(h, "done"),
                    disabled: pending,
                    onPick: Message.Submitted({
                      recordId: target.recordId,
                      operation: "ConfirmRecord",
                    }),
                  },
                ]
              : [],
            recordActions(h, {
              edit: Message.OpenedForm({ editing: target }),
              remove: Message.RequestedDeletion({ recordId: target.recordId }),
              disabled: pending,
            }),
          ]
        : [];

      return h.section
        .attr("aria-busy", loading ? "true" : "false")
        .class("@container space-y-2 text-sm")
        .children(
          h.h3
            .ref(heading)
            .attr("tabindex", "-1")
            .class("sr-only scroll-mt-20")
            .children("Records"),
          recordChoices(h, {
            label: "Show records",
            choices: kinds.map(({ selection, label }) => ({
              selection,
              label,
              count:
                loadedValue(query) === null
                  ? null
                  : current.filter(({ kind }) => selection === null || kind === selection).length,
            })),
            selection: chosenKind,
            onChoose: (kind) => Message.ChoseKind({ kind }),
            add: addTo(h, {
              label: "Add record",
              disabled: loading,
              onPress: Message.OpenedForm({ editing: null }),
            }).ref(addButton),
          }),
          shown.length > 0
            ? ContextMenu(h, {
                key: "records",
                label: target?.title ?? "Record actions",
                open: target ? menu : null,
                onChange: (change) => Message.ChangedMenu({ change }),
                sections,
                view: (area) =>
                  h.ul
                    .onMount(revealChosen({}))
                    .class(
                      "divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface",
                    )
                    .children(shown.map((record) => row(record, area))),
              })
            : loading
              ? paneLoadingMark(h)
              : !AsyncResult.isFailure(query) &&
                h.p
                  .class("rounded-xl border border-dashed border-line px-5 py-4 text-ink-muted")
                  .children(nothingListed[chosenKind ?? "all"]),
          h.p
            .attr("role", "status")
            .class(problem ? "text-ink-muted" : "sr-only")
            .children(problem ?? announcement),
          form &&
            RecordForm(h, {
              key: form.editing?.recordId ?? "new",
              props: {
                owner: h.props.owner,
                projectId: h.props.projectId,
                editing: form.editing,
                latest:
                  form.editing && loadedValue(query) !== null
                    ? latestOf(form.editing.recordId)
                    : form.editing,
              },
              onEmit: {
                Closed: () => Message.ClosedForm(),
                Confirmed: ({ recordId }) =>
                  Message.Submitted({ recordId, operation: "ConfirmRecord" }),
                Saved: Message.Saved,
              },
            }),
          selected &&
            Dialog(h, {
              key: "delete-record",
              title: "Delete record?",
              open: true,
              onClose: Message.Cancelled(),
              dismissible: !pending,
              returnFocus: !pending,
              content: [
                h.div.class("space-y-4 text-sm").children(
                  h.p.class("font-semibold wrap-anywhere").children(selected.title),
                  h.p.children(
                    "This permanently deletes the record. The collected session stays intact.",
                  ),
                  restore &&
                    h.p
                      .class("wrap-anywhere")
                      .children(`This puts "${restore.title}" back in force.`),
                  h.div.class("flex justify-end gap-3").children(
                    Button(h, { disabled: pending, onPress: Message.Cancelled() }).children(
                      "Cancel",
                    ),
                    Button(h, {
                      disabled: pending,
                      tone: "danger",
                      onPress: Message.Submitted({
                        operation: "DeleteRecord",
                        recordId: selected.recordId,
                      }),
                    }).children("Delete record"),
                  ),
                ),
              ],
            }),
        );
    },
  })
  .pipe(
    Component.provide(Layer.mergeAll(ReadRecords.layer, ReadClients.layer, ChangeRecord.layer)),
  );
