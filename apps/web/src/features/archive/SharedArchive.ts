import { Array as Arr, DateTime, Effect, Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { Archive } from "lucide";

import { Hub } from "#/rpc/Hub.ts";
import { Button } from "#/ui/Button.ts";
import { formatBytes } from "#/ui/formatBytes.ts";
import { Icon } from "#/ui/Icon.ts";
import { plural } from "#/ui/plural.ts";
import { recoveryActions, recoveryDetails, recoveryRow } from "#/ui/recoveryRow.ts";
import { sectionBody, titleHeading } from "#/ui/sectionBand.ts";
import { maximumBatchRuns } from "@fleetfrog/protocol/domain/activity";
import { archiveCopies } from "@fleetfrog/protocol/domain/archiveCopies";
import { expandHome } from "@fleetfrog/protocol/domain/cloneDestination";
import { Machine, Repository, machineLabel } from "@fleetfrog/protocol/domain/fleet";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import {
  SharedArchivePage,
  SharedArchiveEntry,
  type ArchiveReview,
} from "@fleetfrog/protocol/domain/sharedArchive";

import { ActionForm, formMessages, ready, submission } from "../actions/ActionForm.ts";
import { StartBatch, startBatch } from "../actions/StartBatch.ts";
import { ArchiveLabel } from "./ArchiveLabel.ts";
import { savedCopy } from "./savedCopy.ts";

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
  CountChanged: {},
  Toggled: { id: Schema.String },
  ReviewedDeletion: {},
  CancelledDeletion: {},
  ConfirmedDeletion: {},
  Selected: { machineId: MachineId },
  Received: { machineId: MachineId, count: Schema.Int, result: SharedArchivePage },
  Reviewed: { entry: SharedArchiveEntry },
  Changed: { path: Schema.String },
});

const load = (machineId: MachineId, count: number) =>
  ReviewSharedArchive.make({ machineId, path: "" }).pipe(
    Command.map((result) => Message.Received({ machineId, count, result })),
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

  return result.entries.length === 0
    ? "No copies saved here yet. Choose Archive on a repo to save one."
    : null;
}

function canDelete(machine: Machine) {
  return machine.connection._tag === "Online" && machine.connection.capabilities.deletesArchives;
}

const archiveTitle = Html.ref("Shared archive", "h2");
const deletionTitle = Html.ref("Review saved copies", "h3");
const deleteButton = Html.ref("Select saved copies", "button");
const unselected = { selected: [], confirming: false };

export const SharedArchive = Html.component({
  name: "SharedArchive",
  props: Schema.Struct({
    machines: Schema.NonEmptyArray(Machine),
    sources: Schema.Array(Machine),
    repositories: Schema.Array(Repository),
    deleting: Schema.Array(Schema.String),
    count: Schema.Int,
  }),
  model: Schema.Struct({
    ...submission,
    selected: Schema.Array(Schema.String),
    confirming: Schema.Boolean,
    machineId: MachineId,
    result: Schema.NullOr(SharedArchivePage),
    entry: Schema.NullOr(SharedArchiveEntry),
    path: Schema.String,
  }),
  message: Message,
})
  .make({
    init: ($) => {
      const machineId = ($.props.machines.find(canDelete) ?? $.props.machines[0]).id;

      return $.set({ ...ready, ...unselected, machineId, result: null, entry: null, path: "" }).run(
        load(machineId, $.props.count),
      );
    },
    onPropsChange: ({ count, deleting, machines }, previous) =>
      count !== previous.count ||
      previous.deleting.some((id) => !deleting.includes(id)) ||
      previous.machines.some((m) => !machines.some((current) => current.id === m.id))
        ? Message.CountChanged()
        : undefined,
    update: {
      CountChanged: ($) => {
        const machine = $.props.machines.find((m) => m.id === $.model.machineId);

        if (machine) {
          return $.run(load(machine.id, $.props.count));
        }

        const machineId = ($.props.machines.find(canDelete) ?? $.props.machines[0]).id;

        return $.evolve({ ...ready, ...unselected, machineId, entry: null, result: null }).run(
          load(machineId, $.props.count),
        );
      },
      Toggled: ($, { id }) => {
        const { selected } = $.model;

        return $.evolve({
          selected: selected.includes(id)
            ? selected.filter((value) => value !== id)
            : [...selected, id],
        });
      },
      ReviewedDeletion: ($) =>
        $.evolve({ ...ready, confirming: true }).run(
          HtmlCommand.focus(deletionTitle, () => Component.noop),
        ),
      CancelledDeletion: ($) =>
        $.evolve({ ...ready, confirming: false }).run(
          HtmlCommand.focus(deleteButton, () => Component.noop),
        ),
      ConfirmedDeletion: ($) => {
        const { machineId, result, selected, confirming, pending } = $.model;

        if (pending || !confirming || result?._tag !== "Available") {
          return $.model;
        }

        const chosen = result.entries.filter(({ record }) => selected.includes(record.id));

        if (!Arr.isReadonlyArrayNonEmpty(chosen) || chosen.length !== selected.length) {
          return $.model;
        }

        return $.evolve({ pending: true, error: null }).run(
          startBatch({
            _tag: "Targeted",
            runs: Arr.map(chosen, ({ record }) => ({
              machineId,
              request: { _tag: "DeleteArchive" as const, record },
            })),
          }),
        );
      },
      Selected: ($, { machineId }) =>
        $.evolve({ ...ready, ...unselected, machineId, entry: null, result: null }).run(
          load(machineId, $.props.count),
        ),
      Received: ($, { machineId, count, result }) => {
        if (machineId !== $.model.machineId || count !== $.props.count) {
          return $.model;
        }

        const keepSelection =
          result._tag === "Available" &&
          $.model.selected.every((id) => result.entries.some(({ record }) => record.id === id));

        const next = $.evolve(keepSelection ? { result } : { result, ...unselected });

        return !keepSelection && $.model.confirming
          ? next.run(HtmlCommand.focus(archiveTitle, () => Component.noop))
          : next;
      },
      Reviewed: ($, { entry }) => {
        const { record } = entry;
        const machine = $.props.machines.find((m) => m.id === $.model.machineId);
        const root = machine?.discoveryRoots[0];

        return $.evolve({
          ...ready,
          entry,
          path: root
            ? expandHome(root.path, machine.info.homeDirectory).replace(/\/$/, "") +
              "/" +
              record.originalPath.slice(record.originalPath.lastIndexOf("/") + 1)
            : "",
        });
      },

      Changed: ($, { path }) => $.evolve({ path }),
      Closed: ($) => $.evolve({ ...ready, entry: null }),
      Submitted: ($) => {
        const { machineId, path, entry, pending } = $.model;

        if (!entry || !path || pending) {
          return $.model;
        }

        return $.evolve({ pending: true, error: null }).run(
          startBatch({
            _tag: "Targeted",
            runs: [{ machineId, request: { _tag: "RestoreArchive", path, record: entry.record } }],
          }),
        );
      },
      FailedToConfirm: ($, { error }) => $.evolve({ pending: false, error }),
      Started: ($) => {
        const next = $.evolve({ ...ready, ...unselected, entry: null });

        return $.model.confirming
          ? next.run(HtmlCommand.focus(archiveTitle, () => Component.noop))
          : next;
      },
    },
    view: (h, model) => {
      const { machineId, result, entry, path, selected, confirming, pending } = model;
      const fleet = { machines: h.props.sources, repositories: h.props.repositories };
      const count = plural(selected.length, "copy", "copies");
      const machine = h.props.machines.find((m) => m.id === machineId);

      return h.section.class("mb-6 text-sm").children(
        h.div
          .class(titleHeading)
          .children(
            h.h2
              .ref(archiveTitle)
              .attr("tabindex", "-1")
              .class("text-base font-semibold scroll-mt-20 outline-none")
              .children("Shared archive"),
          ),
        h.div.class(sectionBody + " divide-y divide-line").children(
          h.div.class("flex flex-wrap items-center gap-2 px-4 py-3").children(
            h.props.machines.length > 1 &&
              !confirming &&
              h.label.attr("for", "restore-machine").children("Use"),
            h.props.machines.length === 1 &&
              !confirming &&
              machine &&
              h.span.class("wrap-anywhere").children(`Using ${machineLabel(machine)}`),
            h.props.machines.length > 1 &&
              !confirming &&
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
            !confirming &&
              Button(h, { tone: "quiet", onPress: Message.Selected({ machineId }) }).children(
                "Refresh",
              ),
            !confirming &&
              selected.length > 0 &&
              Button(h, {
                className: "ml-auto",
                tone: "quietDanger",
                onPress: Message.ReviewedDeletion(),
              })
                .ref(deleteButton)
                .children(`Delete ${count}…`),
            confirming &&
              h.div
                .class("space-y-1")
                .children(
                  h.h3
                    .ref(deletionTitle)
                    .attr("tabindex", "-1")
                    .class("font-medium scroll-mt-20 outline-none")
                    .children(`Permanently delete ${count} from the shared archive?`),
                  h.p("This skips the Trash. You can't undo it."),
                ),
          ),
          h.p
            .attr("role", "status")
            .class("empty:hidden px-4 py-3 text-ink-muted")
            .children(archiveStatus(machine, result)),
          machine &&
            result?._tag === "Available" &&
            result.entries.length > 0 &&
            h.ul.children(
              result.entries
                .filter(({ record }) => !confirming || selected.includes(record.id))
                .map((copy) => {
                  const { record: item, sourceName, sourceId } = copy;
                  const busy = h.props.deleting.includes(item.id);

                  const { matchingIds, checkoutMachines } = archiveCopies(
                    fleet,
                    result.entries,
                    copy,
                  );

                  const origin = h.props.sources.find((candidate) => candidate.id === sourceId);

                  return h.li
                    .key(item.id)
                    .class(recoveryRow)
                    .children(
                      canDelete(machine) && !confirming && !busy
                        ? h.label
                            .class("-m-2 flex size-10 cursor-pointer items-center justify-center")
                            .children(
                              h.input
                                .attr("type", "checkbox")
                                .class("size-4")
                                .attr(
                                  "aria-label",
                                  `Select ${item.originalPath} from ${sourceName}, saved ${DateTime.formatIso(item.archivedAt)}`,
                                )
                                .checked(selected.includes(item.id))
                                .disabled(
                                  selected.length >= maximumBatchRuns &&
                                    !selected.includes(item.id),
                                )
                                .on("change", Message.Toggled({ id: item.id })),
                            )
                        : Icon(h, Archive, "text-ink-muted max-md:mt-0.5"),
                      h.div.class(recoveryDetails).children(
                        h.div
                          .class("space-y-0.5")
                          .children(
                            ArchiveLabel(
                              h,
                              item.originalPath.split("/").at(-1) ?? item.originalPath,
                              item.id,
                              origin,
                              sourceName,
                            ),
                            h.p
                              .class("font-mono text-xs break-all text-ink-muted")
                              .children(item.originalPath),
                          ),
                        h.div.class("space-y-0.5").children(
                          savedCopy(h, {
                            ...item,
                            checkoutMachines,
                            matchingCopy: matchingIds.some(
                              (id) => !selected.includes(id) && !h.props.deleting.includes(id),
                            ),
                          }),
                          busy
                            ? h.p("Deleting…")
                            : copy.deleting && h.p("Select this copy to finish deleting it."),
                        ),
                      ),
                      !busy &&
                        !confirming &&
                        !copy.deleting &&
                        h.div
                          .class(recoveryActions)
                          .children(
                            Button(h, { onPress: Message.Reviewed({ entry: copy }) }).children(
                              "Restore…",
                            ),
                          ),
                    );
                }),
            ),
          machine &&
            result?._tag === "Available" &&
            result.entries.length > 0 &&
            !canDelete(machine) &&
            h.p
              .class("px-4 py-3 text-ink-muted")
              .children("Update the agent to delete saved copies."),
          confirming &&
            h.div.class("space-y-3 px-4 py-3").children(
              model.error &&
                h.p.attr("role", "alert").class("text-danger").children(model.error.message),
              h.div.class("flex flex-wrap justify-end gap-2 max-md:[&_button]:min-h-11").children(
                Button(h, { disabled: pending, onPress: Message.CancelledDeletion() }).children(
                  "Cancel",
                ),
                Button(h, {
                  disabled: pending,
                  tone: "danger",
                  onPress: Message.ConfirmedDeletion(),
                }).children(`Delete ${count}`),
              ),
            ),
        ),
        machine &&
          entry &&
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
                .children("From ", entry.record.originalPath, ` on ${entry.sourceName}`),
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
              reviewFiles(h, entry.record.review, "restore"),
            ],
          }),
      );
    },
  })
  .pipe(Component.provide([ReviewSharedArchive.layer, StartBatch.layer]));
