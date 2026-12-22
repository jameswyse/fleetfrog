import { Effect, Layer, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Query, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";

import { AppRoute } from "#/app/routes.ts";
import { loadedValue } from "#/rpc/keepLoaded.ts";
import { ClientError, OwnerClient } from "#/rpc/OwnerClient.ts";
import { stayRefused } from "#/rpc/stayRefused.ts";
import { agentNames } from "#/ui/agentNames.ts";
import { Button } from "#/ui/Button.ts";
import { Dialog } from "#/ui/Dialog.ts";
import { RelativeTime } from "#/ui/RelativeTime.ts";
import { ProjectRecord, ProjectSnapshot, RecordTarget } from "@fleetfrog/protocol/projects";

import { failureOf } from "../sessions/sessionFailure.ts";
import { instant, machineName, sessionTitle } from "../sessions/sessionsView.ts";
import { icon } from "./directoryIcons.ts";
import { action, subtle } from "./directoryModel.ts";

const heading = Html.ref("Where it stands", "h3");
const previewSize = 5;
const refused = "The hub refused this request. Check which account you're using.";

const project = { owner: Schema.String, projectId: RecordTarget.fields.projectId };
class ReadRecords extends Query.Service<ReadRecords>()("Projects/records", {
  args: project,
  success: Schema.Array(ProjectRecord),
  error: ClientError,
  staleTime: "30 seconds",
  refetchInterval: "30 seconds",
  idleTimeToLive: "30 seconds",
}) {
  static readonly layer = this.toLayer(
    stayRefused(({ owner, projectId }) =>
      OwnerClient.use((api) =>
        api.request(owner, (client) => client("ReadRecords", { projectId, earlier: true })),
      ),
    ),
  );
}

const change = {
  recordId: RecordTarget.fields.recordId,
  operation: Schema.Literals(["ConfirmRecord", "DeleteRecord"]),
};

const Message = UiSchema.TaggedEnum({
  ToggledEarlier: {},
  RequestedDeletion: { recordId: RecordTarget.fields.recordId },
  Cancelled: {},
  Submitted: change,
  Finished: { announcement: Schema.String, error: Schema.NullOr(Schema.String) },
});

class ChangeRecord extends Command.Service<ChangeRecord>()("Projects/changeRecord", {
  args: { ...project, ...change },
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
  props: Schema.Struct({ ...project, machines: ProjectSnapshot.fields.machines }),
  model: Schema.Struct({
    announcement: Schema.String,
    earlier: Schema.Boolean,
    deleting: Schema.NullOr(Schema.String),
    error: Schema.NullOr(Schema.String),
  }),
  message: Message,
  queries: {
    records: {
      query: ReadRecords,
      args: ({ props: { owner, projectId } }) => ({ owner, projectId }),
    },
  },
})
  .make({
    init: () => ({ announcement: "", earlier: false, deleting: null, error: null }),
    update: {
      ToggledEarlier: ($) => $.evolve({ earlier: !$.model.earlier }),
      RequestedDeletion: ($, { recordId }) => $.evolve({ deleting: recordId, error: null }),
      Cancelled: ($) => $.evolve({ deleting: null, error: null }),
      Submitted: ($, { operation, recordId }) =>
        $.evolve({ announcement: "", error: null }).run(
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
    view: (h, { earlier, deleting, error, announcement }) => {
      const query = h.queries.records;
      const records = loadedValue(query) ?? [];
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
      const previous = records.filter((r) => r.replacedBy !== null);
      const current = records.filter((r) => r.replacedBy === null);
      const selected = records.find((r) => r.recordId === deleting);

      const restore =
        selected?.replacedBy === null && previous.find((r) => r.replacedBy === deleting);

      const row = ({
        recordId,
        title,
        kind,
        explanation,
        source,
        recordedAt,
        recordedBy,
        confirmedAt,
        replacedBy,
      }: ProjectRecord) => {
        const at = instant(recordedAt);
        const successor = records.find((r) => r.recordId === replacedBy);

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
              h.p
                .attr("dir", "auto")
                .class(successor ? "text-ink-muted" : "font-semibold")
                .children(title),
              explanation &&
                h.p
                  .attr("dir", "auto")
                  .class("mt-0.5 max-w-[70ch] whitespace-pre-line text-ink-muted")
                  .children(explanation),
              successor && h.p.class("text-ink-muted").children(`Replaced by "${successor.title}"`),
              h.div
                .class(
                  "mt-1 flex min-w-0 flex-wrap items-center gap-x-3 text-[13px] text-ink-muted",
                )
                .children(
                  source
                    ? [
                        h.a
                          .attr(
                            "href",
                            AppRoute.Session.href({ params: { session: source.session } }),
                          )
                          .class(
                            "block min-h-6 max-w-full truncate text-accent-text hover:underline sm:max-w-[32ch]",
                          )
                          .children(sessionTitle(source)),
                        h.span.children(
                          `${agentNames[source.tool]} on ${machineName({ machines }, source.machine)}`,
                        ),
                      ]
                    : [
                        h.span.children(recordedBy ? `Client ${recordedBy.slice(0, 8)}` : "You"),
                        "No session linked",
                      ],
                  at && RelativeTime(h, { key: recordId, props: { at } }),
                ),
            ),
            h.div
              .class(
                "flex min-h-9 items-center gap-2 text-ink-muted max-sm:justify-between" +
                  (kind === "decision"
                    ? " max-sm:col-start-1 max-sm:row-start-1 max-sm:justify-self-end max-sm:-my-2"
                    : ""),
              )
              .children(
                kind === "result" &&
                  (confirmedAt
                    ? h.span
                        .class("inline-flex items-center gap-1 font-medium text-clean")
                        .children(icon(h, "done"), "Confirmed by you")
                    : h.span.class("inline-flex items-center gap-3").children(
                        "Claimed",
                        !successor &&
                          Button(h, {
                            disabled: pending,
                            onPress: Message.Submitted({ recordId, operation: "ConfirmRecord" }),
                          })
                            .attr("aria-label", `Confirm ${title}`)
                            .children("Confirm"),
                      )),
                h.button
                  .class(subtle + " ml-auto hover:text-danger")
                  .attrs({ "aria-label": `Delete ${title}`, title: "Delete record" })
                  .disabled(pending)
                  .on("click", Message.RequestedDeletion({ recordId }))
                  .children(icon(h, "trash")),
              ),
          );
      };

      return h.section
        .attr("aria-busy", AsyncResult.isInitial(query) ? "true" : "false")
        .class("peer/records space-y-2 text-sm [&_button]:scroll-mt-48 lg:[&_button]:scroll-mt-20")
        .children(
          h.div.class("flex min-h-9 items-center justify-between gap-2").children(
            h.h3
              .ref(heading)
              .attr("tabindex", "-1")
              .class("scroll-mt-48 font-semibold lg:scroll-mt-20")
              .children("Where it stands"),
            (current.length > previewSize || previous.length > 0) &&
              h.button
                .class(action)
                .attr("aria-expanded", earlier ? "true" : "false")
                .on("click", Message.ToggledEarlier())
                .children(earlier ? "Hide earlier" : "Show earlier"),
          ),
          records.length > 0
            ? h.ul
                .class("divide-y divide-line rounded-xl border border-line bg-surface")
                .children(
                  (earlier ? current : current.slice(0, previewSize)).map(row),
                  earlier && previous.map(row),
                )
            : !AsyncResult.isFailure(query) &&
                h.p
                  .class("rounded-xl border border-dashed border-line px-5 py-4 text-ink-muted")
                  .children(
                    AsyncResult.isInitial(query)
                      ? "Loading records…"
                      : "No records yet. Use record in the CLI or an MCP client to save a decision or result.",
                  ),
          h.p
            .attr("role", "status")
            .class(problem ? "text-ink-muted" : "sr-only")
            .children(problem ?? announcement),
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
  .pipe(Component.provide(Layer.merge(ReadRecords.layer, ChangeRecord.layer)));
