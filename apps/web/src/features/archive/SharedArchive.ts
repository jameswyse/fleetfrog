import { Effect, Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { Hub } from "#/rpc/Hub.ts";
import { Button } from "#/ui/Button.ts";
import { formatBytes } from "#/ui/formatBytes.ts";
import { plural } from "#/ui/plural.ts";
import { sectionBody, titleHeading } from "#/ui/sectionBand.ts";
import { expandHome } from "@fleetfrog/protocol/domain/cloneDestination";
import { Machine, machineLabel } from "@fleetfrog/protocol/domain/fleet";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import {
  SharedArchivePage,
  SharedRecord,
  type ArchiveReview,
} from "@fleetfrog/protocol/domain/sharedArchive";

import { ActionForm, formMessages, ready, submission } from "../actions/ActionForm.ts";
import { StartBatch, startBatch } from "../actions/StartBatch.ts";

export function usesSharedArchive(machine: Machine) {
  return (
    machine.connection._tag === "Online" &&
    machine.connection.capabilities.sharedArchive === true &&
    machine.connection.capabilities.allowedTiers.includes("cleanup") &&
    machine.features.repositories
  );
}

export class ReviewSharedArchive extends Command.Service<ReviewSharedArchive>()(
  "web/ReviewSharedArchive",
  {
    args: { machineId: MachineId, path: Schema.String },
    success: SharedArchivePage,
  },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      Hub,
      (hub) => (input) =>
        hub
          .request((client) => client.ReviewSharedArchive(input))
          .pipe(
            Effect.catch((error) =>
              Effect.succeed(SharedArchivePage.cases.Failed.make({ message: error.message })),
            ),
          ),
    ),
  );
}

export function reviewFiles<M>(h: Html.H<M>, review: ArchiveReview, action: "archive" | "restore") {
  const list = (paths: readonly string[]) =>
    h.ul
      .class("space-y-0.5 font-mono text-xs break-all")
      .children(paths.map((path) => h.li.key(path).children(path)));

  const names = (paths: readonly string[]) =>
    h.div.children(
      list(paths.slice(0, 3)),
      paths.length > 3 &&
        h.details.children(
          h.summary
            .class("cursor-pointer py-1 text-ink-muted")
            .children(`${paths.length - 3} more`),
          list(paths.slice(3)),
        ),
    );

  return h.div.class("divide-y divide-line rounded-md border border-line bg-canvas px-3").children(
    h.dl.class("flex flex-wrap justify-between gap-3 py-3").children(
      (
        [
          ["Original", formatBytes(review.beforeBytes)],
          [action === "restore" ? "To restore" : "Files to keep", formatBytes(review.keptBytes)],
          ["Left out", formatBytes(review.beforeBytes - review.keptBytes)],
        ] as const
      ).map(([key, value]) =>
        h.div
          .key(key)
          .children(
            h.dt.class("text-xs text-ink-muted").children(key),
            h.dd.class("font-medium tabular-nums").children(value),
          ),
      ),
    ),
    h.div
      .class("space-y-1.5 py-3")
      .children(
        h.p
          .class("font-medium")
          .children(
            `${action === "restore" ? "Restore" : "Keep"} ${plural(review.files, "file")}, including Git history`,
          ),
        review.kept.length > 0 &&
          h.p.class("text-ink-muted").children("Includes these local files"),
        names(review.kept),
      ),
    review.excluded.length > 0 &&
      h.div
        .class("space-y-1.5 py-3")
        .children(
          h.p
            .class("font-medium")
            .children(action === "restore" ? "Not in this archive" : "Leave out"),
          names(review.excluded),
        ),
  );
}

const Message = UiSchema.TaggedEnum({
  ...formMessages,
  Selected: { machineId: MachineId },
  Received: { machineId: MachineId, result: SharedArchivePage },
  Reviewed: { record: SharedRecord },
  Changed: { path: Schema.String },
});

const load = (machineId: MachineId) =>
  ReviewSharedArchive.make({ machineId, path: "" }).pipe(
    Command.map((result) => Message.Received({ machineId, result })),
  );

function archiveStatus(machine: Machine | undefined, result: SharedArchivePage | null) {
  if (!machine) {
    return "Choose an online machine.";
  }

  if (!result) {
    return "Checking the shared archive…";
  }

  if (result._tag === "Failed") {
    return result.message;
  }

  return result.records.length === 0
    ? "No copies saved here yet. Choose Archive on a repo to save one."
    : null;
}

export const SharedArchive = Html.component({
  name: "SharedArchive",
  props: Schema.Struct({ machines: Schema.NonEmptyArray(Machine) }),
  model: Schema.Struct({
    ...submission,
    machineId: MachineId,
    result: Schema.NullOr(SharedArchivePage),
    record: Schema.NullOr(SharedRecord),
    path: Schema.String,
  }),
  message: Message,
})
  .make({
    init: ($) => {
      const machineId = $.props.machines[0].id;

      return $.set({ ...ready, machineId, result: null, record: null, path: "" }).run(
        load(machineId),
      );
    },
    update: {
      Selected: ($, { machineId }) =>
        $.evolve({ ...ready, machineId, record: null, result: null }).run(load(machineId)),
      Received: ($, { machineId, result }) =>
        machineId === $.model.machineId ? $.evolve({ result }) : $.model,
      Reviewed: ($, { record }) => {
        const machine = $.props.machines.find((m) => m.id === $.model.machineId);
        const root = machine?.discoveryRoots[0];

        return $.evolve({
          ...ready,
          record,
          path: root
            ? expandHome(root.path, machine.info.homeDirectory).replace(/\/$/, "") +
              "/" +
              record.originalPath.slice(record.originalPath.lastIndexOf("/") + 1)
            : "",
        });
      },

      Changed: ($, { path }) => $.evolve({ path }),
      Closed: ($) => $.evolve({ ...ready, record: null }),
      Submitted: ($) => {
        const { machineId, path, record, pending } = $.model;

        if (!record || !path || pending) {
          return $.model;
        }

        return $.evolve({ pending: true, error: null }).run(
          startBatch({
            _tag: "Targeted",
            runs: [{ machineId, request: { _tag: "RestoreArchive", path, record } }],
          }),
        );
      },
      FailedToConfirm: ($, { error }) => $.evolve({ pending: false, error }),
      Started: ($) => $.evolve({ ...ready, record: null }),
    },
    view: (h, model) => {
      const { machineId, result, record, path } = model;
      const machine = h.props.machines.find((m) => m.id === machineId);

      return h.section.class("mb-6 text-sm").children(
        h.div
          .class(titleHeading)
          .children(h.h2.class("text-base font-semibold").children("Shared archive")),
        h.div.class(sectionBody + " divide-y divide-line").children(
          h.div.class("flex flex-wrap items-center gap-2 px-4 py-3").children(
            h.label.attr("for", "restore-machine").children("Restore on"),
            h.select
              .attr("id", "restore-machine")
              .class("max-w-full rounded-md border border-line bg-canvas px-2 py-1.5")
              .value(machineId)
              .on("change", ({ value }) => Message.Selected({ machineId: MachineId.make(value) }))
              .children(
                h.props.machines.map((m) =>
                  h.option.key(m.id).attr("value", m.id).children(machineLabel(m)),
                ),
              ),
            Button(h, { tone: "quiet", onPress: Message.Selected({ machineId }) }).children(
              "Refresh",
            ),
          ),
          h.p
            .attr("role", "status")
            .class("empty:hidden px-4 py-3 text-ink-muted")
            .children(archiveStatus(machine, result)),
          machine &&
            result?._tag === "Available" &&
            result.records.map((item) =>
              h.div
                .key(item.id)
                .class("flex flex-wrap items-center justify-between gap-3 px-4 py-3")
                .children(
                  h.div
                    .class("min-w-0")
                    .children(
                      h.p
                        .class("font-medium [overflow-wrap:anywhere]")
                        .children(
                          item.originalPath.split("/").at(-1),
                          " on ",
                          result.sources[item.id],
                        ),
                      h.p
                        .class("font-mono text-xs break-all text-ink-muted")
                        .children(item.originalPath),
                      h.p
                        .class("mt-1 text-xs text-ink-muted")
                        .children(
                          new Date(item.archivedAt.epochMilliseconds).toLocaleString(),
                          " · ",
                          formatBytes(item.storedBytes),
                        ),
                    ),
                  Button(h, { onPress: Message.Reviewed({ record: item }) }).children("Restore…"),
                ),
            ),
        ),
        machine &&
          record &&
          ActionForm(h, {
            ...model,
            title: `Restore on ${machineLabel(machine)}?`,
            label: "Restore copy",
            disabled: !path,
            onClose: Message.Closed(),
            onSubmit: Message.Submitted(),
            body: [
              h.p
                .class("[overflow-wrap:anywhere]")
                .children(
                  "From ",
                  record.originalPath,
                  result?._tag === "Available" && ` on ${result.sources[record.id]}`,
                ),
              h.label.class("block space-y-2").children(
                h.span("New folder"),
                h.input
                  .class("block w-full rounded-md border border-line bg-canvas px-3 py-2 font-mono")
                  .value(path)
                  .on("input", ({ value }) => Message.Changed({ path: value })),
              ),
              h.p(
                "Choose a new name directly inside a repo folder. The shared archive stays in place.",
              ),
              reviewFiles(h, record.review, "restore"),
            ],
          }),
      );
    },
  })
  .pipe(Component.provide([ReviewSharedArchive.layer, StartBatch.layer]));
