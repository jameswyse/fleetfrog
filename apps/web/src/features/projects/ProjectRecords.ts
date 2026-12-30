import { Layer, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { Html, HtmlCommand, HtmlSubscription } from "effect/ui/html";
import { FileText } from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { MachineIcons } from "#/rpc/Hub.ts";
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
import { revealSelected } from "#/ui/revealSelected.ts";
import { ProjectRecord, ProjectSnapshot, RecordTarget } from "@fleetfrog/protocol/projects";

import { versionLabel } from "../library/libraryLabels.ts";
import { withInlineCode } from "../markdown/withInlineCode.ts";
import { phoneWidth } from "../overview/phoneDetails.ts";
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
import { recordKind } from "./recordKind.ts";
import { recordOrigin } from "./recordOrigin.ts";
import { ReadRecords, recordsOf } from "./recordQueries.ts";
import { recordVersions } from "./recordVersions.ts";

import type { ProjectRoute } from "./projectSelection.ts";

const heading = Html.ref("Records", "h3");
const addButton = Html.ref("Add record", "button");
const recordButton = Html.ref("Record", "button");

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
  Resized: { phone: Schema.Boolean },
  ChoseKind: { kind: Schema.NullOr(Kind) },
  ChangedMenu: { change: ContextMenuChange },
  ToggledRecord: { recordId: Schema.NullOr(RecordTarget.fields.recordId) },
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
    phone: Schema.Boolean,
    menu: Schema.NullOr(OpenContextMenu),
    announcement: Schema.String,
    form: Schema.NullOr(Schema.Struct({ editing: Schema.NullOr(ProjectRecord) })),
    deleting: Schema.NullOr(Schema.String),
    error: Schema.NullOr(Schema.String),
  }),
  message: Message,
  queries: {
    icons: {
      query: MachineIcons,
      args: ({ props: { route }, model: { phone } }) =>
        phone && route.search.record === undefined ? undefined : {},
    },
    records: {
      query: ReadRecords,
      args: ({ props: { owner, projectId } }) => ({ owner, projectId }),
    },
    clients: { query: ReadClients, args: ({ props: { owner } }) => ({ owner }) },
  },
})
  .make({
    subscriptions: () => [
      HtmlSubscription.onMediaQuery(phoneWidth, (phone) => Message.Resized({ phone })),
    ],
    init: () => ({
      phone: false,
      menu: null,
      announcement: "",
      form: null,
      deleting: null,
      error: null,
    }),
    update: {
      Resized: ($, { phone }) => $.evolve({ phone }),
      ChoseKind: ($, { kind }) => $.run(showKind($.props.route, kind)),
      ChangedMenu: ($, { change }) => $.evolve({ menu: changedMenu(change) }),
      ToggledRecord: ($, { recordId }) =>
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
          HtmlCommand.focus(added ? addButton : recordButton.at(recordId), ({ found }) =>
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
    view: (h, { phone, menu, form, deleting, error, announcement }) => {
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

      const says = ({ title, explanation, library }: ProjectRecord, className: string | null) => [
        className && h.p.attr("dir", "auto").class(className).children(withInlineCode(h, title)),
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
              "mt-1 flex w-fit max-w-full items-center gap-1.5 leading-6 max-md:min-h-11 text-accent-text hover:underline",
            )
            .children(
              Icon(h, FileText, "size-4 shrink-0"),
              h.span.attr("dir", "auto").class("truncate").children(library.title),
              h.span.class("shrink-0").children(versionLabel(library.version)),
            ),
      ];

      const origin = ({
        recordId,
        source,
        reportedOrigin,
        recordedBy,
        recordedAt,
      }: ProjectRecord) => {
        const at = instant(recordedAt);

        return [
          ...recordOrigin(h, {
            key: recordId,
            icons: loadedValue(h.queries.icons) ?? [],
            source,
            reportedOrigin,
            client: recordedBy,
            clients,
            machines,
            project,
          }),
          at && RelativeTime(h, { key: recordId, props: { at } }),
        ];
      };

      const details = h.div.class(
        "mt-1 flex min-w-0 flex-wrap items-center gap-x-3 text-[0.8125rem] text-ink-muted max-md:[&>a]:min-h-11 max-md:[&>a]:content-center",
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
        const open = chosen?.recordId === recordId;
        const showDetails = !phone || open;
        const earlier = showDetails ? earlierThan(record) : [];
        const versions = plural(earlier.length, "earlier version");
        const toggle = Message.ToggledRecord({ recordId: open ? null : recordId });
        const status = recordKind(record);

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
                phone
                  ? (open ? h.button.onMount(revealSelected()) : h.button)
                      .ref(recordButton.at(recordId))
                      .attr("aria-expanded", open ? "true" : "false")
                      .class(
                        "flex min-h-11 min-w-0 scroll-mt-20 items-center justify-between gap-3 text-start",
                      )
                      .on("click", toggle)
                      .children(
                        h.span.class("min-w-0 wrap-anywhere").children(
                          h.span
                            .attr("dir", "auto")
                            .class("font-semibold", open ? "block" : "line-clamp-2")
                            .children(withInlineCode(h, title)),
                          h.span
                            .class(
                              "mt-1 flex items-center gap-1.5 text-[0.8125rem] " +
                                (status.tone || "text-ink-muted"),
                            )
                            .children(Icon(h, status.icon, "size-3.5 shrink-0"), status.label),
                        ),
                        icon(h, open ? "up" : "down"),
                      )
                  : h.span
                      .class("self-start text-ink-muted @max-3xl:col-start-1 @max-3xl:row-start-1")
                      .children(kind === "result" ? "Result" : "Decision"),
                showDetails &&
                  h.div.class("min-w-0 wrap-anywhere max-xs:wrap-break-word").children(
                    says(record, phone ? null : "font-semibold"),
                    details.children(
                      origin(record),
                      phone && earlier.length > 0 && versions,
                      !phone &&
                        earlier.length > 0 &&
                        h.button
                          .class("min-h-6 text-accent-text hover:underline")
                          .attrs({
                            "aria-expanded": open ? "true" : "false",
                            "aria-label": `${versions} of ${title}`,
                          })
                          .on("click", toggle)
                          .children(versions),
                    ),
                  ),
                showDetails &&
                  h.div
                    .class(
                      "flex min-h-9 max-md:flex-wrap items-center gap-2 self-start text-ink-muted @max-3xl:-me-2.5 @max-3xl:justify-between @3xl:-my-2" +
                        (!phone && kind === "decision"
                          ? " @max-3xl:col-start-1 @max-3xl:row-start-1 @max-3xl:-my-2 @max-3xl:justify-self-end"
                          : ""),
                    )
                    .children(
                      kind === "result" &&
                        (confirmedAt
                          ? !phone && confirmed
                          : h.span.class("inline-flex items-center gap-3").children(
                              !phone && "Claimed",
                              Button(h, {
                                className: "max-md:min-h-11",
                                disabled: pending,
                                onPress: Message.Submitted({
                                  recordId,
                                  operation: "ConfirmRecord",
                                }),
                              })
                                .attr("aria-label", `Confirm ${title}`)
                                .children("Confirm"),
                            )),
                      h.span.class("ml-auto flex").children(
                        (phone ? h.button : h.button.ref(recordButton.at(recordId)))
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

      return h.section.class("@container space-y-2 text-sm").children(
        h.h3.ref(heading).attr("tabindex", "-1").class("sr-only scroll-mt-20").children("Records"),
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
            ? paneLoadingMark(h, "Hub")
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
                h.div.class("flex flex-wrap justify-end gap-3 max-md:[&>button]:min-h-11").children(
                  Button(h, { disabled: pending, onPress: Message.Cancelled() }).children("Cancel"),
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
