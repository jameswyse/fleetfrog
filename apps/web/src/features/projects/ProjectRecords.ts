import { Effect, Layer, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { FileText } from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { loadedValue } from "#/rpc/keepLoaded.ts";
import { OwnerClient } from "#/rpc/OwnerClient.ts";
import { Button } from "#/ui/Button.ts";
import { Dialog } from "#/ui/Dialog.ts";
import { Icon } from "#/ui/Icon.ts";
import { PanelLoading } from "#/ui/Loading.ts";
import { plural } from "#/ui/plural.ts";
import { RelativeTime } from "#/ui/RelativeTime.ts";
import { ProjectRecord, ProjectSnapshot, RecordTarget } from "@fleetfrog/protocol/projects";

import { versionLabel } from "../library/libraryLabels.ts";
import { failureOf } from "../sessions/sessionFailure.ts";
import { instant } from "../sessions/sessionsView.ts";
import { clientNames, ReadClients } from "./clientNames.ts";
import { icon } from "./directoryIcons.ts";
import { action, subtle } from "./directoryModel.ts";
import { refused } from "./recordFields.ts";
import { RecordForm } from "./RecordForm.ts";
import { recordOrigin } from "./recordOrigin.ts";
import { ReadRecords, recordsOf } from "./recordQueries.ts";

const heading = Html.ref("Where it stands", "h3");
const addButton = Html.ref("Add record", "button");
const editButton = Html.ref("Edit record", "button");
const previewSize = 5;

const change = {
  recordId: RecordTarget.fields.recordId,
  operation: Schema.Literals(["ConfirmRecord", "DeleteRecord"]),
};

const Message = UiSchema.TaggedEnum({
  ToggledAll: {},
  ToggledEarlier: { recordId: RecordTarget.fields.recordId },
  OpenedForm: { editing: Schema.NullOr(ProjectRecord) },
  ClosedForm: {},
  Saved: { recordId: RecordTarget.fields.recordId, announcement: Schema.String },
  LostRow: {},
  RequestedDeletion: { recordId: RecordTarget.fields.recordId },
  Cancelled: {},
  Submitted: change,
  Finished: { announcement: Schema.String, error: Schema.NullOr(Schema.String) },
});

class ChangeRecord extends Command.Service<ChangeRecord>()("Projects/changeRecord", {
  args: { ...recordsOf, ...change },
  success: Message,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      OwnerClient,
      (api) =>
        ({ owner, operation, ...target }) =>
          api
            .write(owner, (connection) => connection.request((client) => client(operation, target)))
            .pipe(
              Effect.match({
                onSuccess: () =>
                  Message.Finished({
                    announcement:
                      operation === "ConfirmRecord" ? "Result confirmed." : "Record deleted.",
                    error: null,
                  }),
                onFailure: (error) =>
                  Message.Finished({
                    announcement: "",
                    error:
                      error._tag === "Denied"
                        ? refused
                        : error._tag === "Conflict"
                          ? "This record changed. Review the latest records and try again."
                          : "Could not save the change. Check your connection and try again.",
                  }),
              }),
              Effect.tap(() => ReadRecords.invalidate()),
            ),
    ),
  );
}

export const ProjectRecords = Html.component({
  name: "ProjectRecords",
  props: Schema.Struct({ ...recordsOf, machines: ProjectSnapshot.fields.machines }),
  model: Schema.Struct({
    announcement: Schema.String,
    all: Schema.Boolean,
    expanded: Schema.Array(RecordTarget.fields.recordId),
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
      announcement: "",
      all: false,
      expanded: [],
      form: null,
      deleting: null,
      error: null,
    }),
    update: {
      ToggledAll: ($) => $.evolve({ all: !$.model.all }),
      ToggledEarlier: ($, { recordId }) =>
        $.evolve({
          expanded: (shown) =>
            shown.includes(recordId)
              ? shown.filter((other) => other !== recordId)
              : [...shown, recordId],
        }),
      OpenedForm: ($, { editing }) =>
        $.evolve({ form: { editing }, announcement: "", error: null }),
      ClosedForm: ($) => $.evolve({ form: null }),
      Saved: ($, { recordId, announcement }) => {
        const added = $.model.form?.editing === null;

        return $.evolve({ form: null, announcement }).run(
          HtmlCommand.focus(added ? addButton : editButton.at(recordId), ({ found }) =>
            found ? Component.noop : Message.LostRow(),
          ),
        );
      },
      LostRow: ($) => $.run(HtmlCommand.focus(heading, () => Component.noop)),
      RequestedDeletion: ($, { recordId }) => $.evolve({ deleting: recordId, error: null }),
      Cancelled: ($) => $.evolve({ deleting: null, error: null }),
      Submitted: ($, { operation, recordId }) =>
        $.evolve({ form: null, announcement: "", error: null }).run(
          ChangeRecord.make({
            operation,
            recordId,
            owner: $.props.owner,
            projectId: $.props.projectId,
          }),
        ),
      Finished: ($, { error, announcement }) =>
        $.evolve({ error, announcement, deleting: null }).run(
          HtmlCommand.focus(heading, () => Component.noop),
        ),
    },
    view: (h, { all, expanded, form, deleting, error, announcement }) => {
      const query = h.queries.records;
      const loading = AsyncResult.isInitial(query) || AsyncResult.isInitial(h.queries.clients);
      const records = loading ? [] : (loadedValue(query) ?? []);
      const clients = clientNames(h.queries.clients);
      const failure = failureOf(query);

      const problem =
        error ??
        (failure === undefined
          ? null
          : failure?._tag === "Denied"
            ? refused
            : "Unable to load records. FleetFrog will try again within a minute.");

      const machines = new Map(h.props.machines.map(({ machineId, label }) => [machineId, label]));
      const pending = h.isRunning(ChangeRecord);
      const replacements = new Map(records.map((record) => [record.replacedBy, record]));
      const current = records.filter((r) => r.replacedBy === null);
      const selected = records.find((r) => r.recordId === deleting);

      const restore = selected?.replacedBy === null && replacements.get(selected.recordId);

      const earlierThan = ({ recordId }: ProjectRecord): ReadonlyArray<ProjectRecord> => {
        const before = replacements.get(recordId);

        return before === undefined ? [] : [before, ...earlierThan(before)];
      };

      const latestOf = (recordId: string): ProjectRecord | null => {
        const record = records.find((r) => r.recordId === recordId);

        return record === undefined || record.replacedBy === null
          ? (record ?? null)
          : latestOf(record.replacedBy);
      };

      const says = ({ title, explanation, library }: ProjectRecord, className: string) => [
        h.p.attr("dir", "auto").class(className).children(title),
        explanation &&
          h.p
            .attr("dir", "auto")
            .class("mt-0.5 max-w-[70ch] whitespace-pre-line text-ink-muted")
            .children(explanation),
        library &&
          h.a
            .attr(
              "href",
              AppRoute.LibraryVersion.href({
                params: { item: library.item, version: library.version },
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
          ...recordOrigin(h, { source, client: recordedBy, clients, machines }),
          at && RelativeTime(h, { key: recordId, props: { at } }),
        ];
      };

      const details = h.div.class(
        "mt-1 flex min-w-0 flex-wrap items-center gap-x-3 text-[13px] text-ink-muted",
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

      const row = (record: ProjectRecord) => {
        const { recordId, title, kind, confirmedAt } = record;
        const earlier = earlierThan(record);
        const versions = plural(earlier.length, "earlier version");
        const open = expanded.includes(recordId);

        return h.li
          .key(recordId)
          .class(
            "grid items-center gap-x-4 gap-y-1 px-4 py-3 sm:grid-cols-[5rem_minmax(0,1fr)_auto] sm:px-5",
          )
          .children(
            h.span
              .class("self-start text-ink-muted max-sm:col-start-1 max-sm:row-start-1")
              .children(kind === "result" ? "Result" : "Decision"),
            h.div.class("min-w-0 wrap-anywhere").children(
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
                    .on("click", Message.ToggledEarlier({ recordId }))
                    .children(versions),
              ),
              open &&
                earlier.length > 0 &&
                h.ol
                  .attr("aria-label", `Earlier versions of ${title}`)
                  .class("mt-2 space-y-3 border-s-2 border-line ps-3")
                  .children(
                    earlier.map((before) =>
                      h.li
                        .key(before.recordId)
                        .class("flex items-start justify-between gap-3")
                        .children(
                          h.div
                            .class("min-w-0")
                            .children(
                              says(before, "text-ink-muted"),
                              details.children(before.confirmedAt && confirmed, origin(before)),
                            ),
                          h.span.class("-my-2").children(deleteButton(before)),
                        ),
                    ),
                  ),
            ),
            h.div
              .class(
                "flex min-h-9 items-center gap-2 self-start text-ink-muted max-sm:-me-2.5 max-sm:justify-between sm:-my-2" +
                  (kind === "decision"
                    ? " max-sm:col-start-1 max-sm:row-start-1 max-sm:justify-self-end max-sm:-my-2"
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
          );
      };

      return h.section
        .attr("aria-busy", loading ? "true" : "false")
        .class("peer/records space-y-2 text-sm [&_button]:scroll-mt-48 lg:[&_button]:scroll-mt-20")
        .children(
          h.div.class("flex min-h-9 items-center justify-between gap-2").children(
            h.h3
              .ref(heading)
              .attr("tabindex", "-1")
              .class("scroll-mt-48 font-semibold lg:scroll-mt-20")
              .children("Where it stands"),
            h.div.class("flex items-center gap-1").children(
              current.length > previewSize &&
                h.button
                  .key("all")
                  .class(action)
                  .attr("aria-expanded", all ? "true" : "false")
                  .on("click", Message.ToggledAll())
                  .children(all ? "Show fewer" : "Show all"),
              !loading &&
                h.button
                  .key("add")
                  .ref(addButton)
                  .class(action)
                  .attr("aria-label", "Add decision or result")
                  .on("click", Message.OpenedForm({ editing: null }))
                  .children(icon(h, "plus"), "Add"),
            ),
          ),
          current.length > 0
            ? h.ul
                .class("divide-y divide-line rounded-xl border border-line bg-surface")
                .children((all ? current : current.slice(0, previewSize)).map(row))
            : loading
              ? PanelLoading(
                  h,
                  "Loading records…",
                  "rounded-xl border border-dashed border-line px-5 py-4",
                )
              : !AsyncResult.isFailure(query) &&
                h.p
                  .class("rounded-xl border border-dashed border-line px-5 py-4 text-ink-muted")
                  .children("No decisions or results yet."),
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
