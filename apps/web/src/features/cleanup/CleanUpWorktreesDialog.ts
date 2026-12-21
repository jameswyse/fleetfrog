import { Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { AppRoute } from "#/app/routes.ts";
import { Button, Spinner } from "#/ui/Button.ts";
import { Dialog } from "#/ui/Dialog.ts";
import { folderName } from "#/ui/folderName.ts";
import { plural } from "#/ui/plural.ts";
import { BatchId, TargetedRun } from "@fleetfrog/protocol/domain/activity";
import { machineLabel } from "@fleetfrog/protocol/domain/fleet";

import { ready, submission } from "../actions/ActionForm.ts";
import { batchResults, StartBatch, startBatch } from "../actions/StartBatch.ts";
import { Inspections, InspectWorktrees } from "./InspectWorktrees.ts";
import { batchUpdates, WaitForBatch } from "./WaitForBatch.ts";
import {
  branchDeletionRuns,
  cleanUpLosses,
  deletedBranchCount,
  removedWorktrees,
} from "./worktreeCleanUp.ts";
import { ReviewProps, worktreeReview } from "./worktreeReview.ts";

const Progress = Schema.Struct({
  attempted: Schema.Int,
  removed: Schema.Int,
  branches: Schema.Int,
});

const Stage = Schema.TaggedUnion({
  Reviewing: { attempted: Schema.Int },
  Removing: { batchId: BatchId, attempted: Schema.Int },
  Removed: { progress: Progress, runs: Schema.NonEmptyArray(TargetedRun) },
  Deleting: { batchId: BatchId, progress: Progress },
  Done: { batchId: BatchId, progress: Progress, deleted: Schema.Int },
  Lost: { batchId: BatchId, message: Schema.String },
});

const Model = Schema.Struct({
  ...submission,
  uncertain: Schema.Boolean,
  stage: Stage,
  inspections: Inspections,
});

const Events = UiSchema.TaggedEnum({ Closed: {} });

const Message = UiSchema.TaggedEnum({
  ...batchResults,
  ...batchUpdates,
  Inspected: { inspections: Inspections },
  Closed: {},
  Submitted: {},
  RetriedDeletion: {},
});

function busy({ stage, pending }: typeof Model.Type) {
  return pending || stage._tag === "Removing" || stage._tag === "Deleting";
}

function reviewList(
  h: Html.H<typeof Message.Type>,
  machine: string,
  { checks }: ReturnType<typeof worktreeReview>,
) {
  return [
    h.p(
      `Each worktree's folder is removed from ${machine}, and its branch moves to the Trash, where you can restore it until you empty it.`,
    ),
    h.ul.class("max-h-[50vh] space-y-3 overflow-y-auto overscroll-contain").children(
      checks.map(({ worktree, check }) =>
        h.li
          .key(worktree.path)
          .class("space-y-0.5")
          .children(
            h.p
              .class("flex items-baseline gap-2")
              .children(
                h.span
                  .class("min-w-0 truncate font-mono text-[13px] font-medium")
                  .children(worktree.branch),
                h.span.class("shrink-0 text-xs text-ink-muted").children(folderName(worktree.path)),
              ),
            h.p
              .class("text-xs text-ink-muted")
              .children(
                check._tag === "Checking" &&
                  h.span
                    .class("inline-flex items-center gap-1.5")
                    .children(Spinner(h), "Checking…"),
                check._tag === "Removable" && cleanUpLosses(check.inspection),
                check._tag === "Kept" &&
                  h.span.class("text-changes").children("Kept. ", check.reason),
              ),
          ),
      ),
    ),
  ];
}

export const CleanUpWorktreesDialog = Html.component({
  name: "CleanUpWorktreesDialog",
  props: ReviewProps,
  model: Model,
  message: Message,
  events: Events,
  restore: false,
})
  .make({
    init: ($) =>
      $.set({
        ...ready,
        uncertain: false,
        stage: { _tag: "Reviewing", attempted: 0 },
        inspections: new Map(),
      }).run(
        InspectWorktrees.make({ machineId: $.props.machine.id, worktrees: $.props.worktrees }).pipe(
          Command.map((inspections) => Message.Inspected({ inspections })),
        ),
      ),
    update: {
      Inspected: ($, { inspections }) => $.evolve({ inspections }),
      Closed: ($) => (busy($.model) ? $.model : $.emit(Events.Closed())),
      Submitted: ($) => {
        if ($.model.pending || $.model.stage._tag !== "Reviewing") {
          return $.model;
        }

        const { runs } = worktreeReview($.props, $.model.inspections);

        return runs === null
          ? $.model
          : $.evolve({
              pending: true,
              error: null,
              stage: { _tag: "Reviewing", attempted: runs.length },
            }).run(startBatch({ _tag: "Targeted", runs }));
      },
      RetriedDeletion: ($) => {
        const { stage, pending } = $.model;

        return pending || stage._tag !== "Removed"
          ? $.model
          : $.evolve({ pending: true, error: null }).run(
              startBatch({ _tag: "Targeted", runs: stage.runs }),
            );
      },
      Started: ($, { batchId }) => {
        const { stage } = $.model;

        if (stage._tag !== "Reviewing" && stage._tag !== "Removed") {
          return $.model;
        }

        return $.evolve({
          pending: false,
          stage:
            stage._tag === "Removed"
              ? { _tag: "Deleting", batchId, progress: stage.progress }
              : { _tag: "Removing", batchId, attempted: stage.attempted },
        }).run(WaitForBatch.make({ batchId }));
      },
      FailedToConfirm: ($, { error }) =>
        $.evolve({
          pending: false,
          error,
          uncertain: $.model.uncertain || error._tag === "HubRequestUnconfirmed",
        }),
      LostBatch: ($, { batchId, message }) =>
        $.evolve({ stage: { _tag: "Lost", batchId, message } }),
      FinishedBatch: ($, { detail }) => {
        const { stage } = $.model;
        const batchId = detail.batch.id;
        const uncertain = $.model.uncertain || detail.batch.counts.Interrupted > 0;
        const completed = detail.runs.map(({ run }) => run);

        if (stage._tag === "Deleting") {
          return $.evolve({
            uncertain,
            stage: {
              _tag: "Done",
              batchId,
              progress: stage.progress,
              deleted: deletedBranchCount(completed),
            },
          });
        }

        if (stage._tag !== "Removing") {
          return $.model;
        }

        const removed = removedWorktrees({ worktrees: $.props.worktrees, runs: completed });
        const runs = branchDeletionRuns({ machineId: $.props.machine.id, removed });

        const progress = {
          attempted: stage.attempted,
          removed: removed.length,
          branches:
            runs?.reduce(
              (sum, { request }) =>
                request._tag === "DeleteBranches" ? sum + request.branches.length : sum,
              0,
            ) ?? 0,
        };

        if (runs === null) {
          return $.evolve({ uncertain, stage: { _tag: "Done", batchId, progress, deleted: 0 } });
        }

        return $.evolve({
          uncertain,
          pending: true,
          stage: { _tag: "Removed", progress, runs },
        }).run(startBatch({ _tag: "Targeted", runs }));
      },
    },
    view: (h, model) => {
      const { stage, pending, error, uncertain } = model;
      const review = worktreeReview(h.props, model.inspections);

      const title = {
        Reviewing: `Clean up ${plural(h.props.worktrees.length, "finished worktree")}?`,
        Removing: "Cleaning up",
        Removed: "Cleaning up",
        Deleting: "Cleaning up",
        Done: uncertain ? "Clean-up results" : "Cleaned up",
        Lost: "Lost track of the clean-up",
      }[stage._tag];

      const retry = stage._tag === "Removed" && !pending;
      const done = stage._tag === "Done" || stage._tag === "Lost";

      return Dialog(h, {
        key: "cleanup",
        open: true,
        title,
        dismissible: !busy(model),
        onClose: Message.Closed(),
        content: [
          h.div.class("space-y-4 text-sm").children(
            stage._tag === "Reviewing" && reviewList(h, machineLabel(h.props.machine), review),
            busy(model) &&
              stage._tag !== "Reviewing" &&
              h.p
                .attr("role", "status")
                .class("flex items-center gap-2")
                .children(
                  Spinner(h),
                  stage._tag === "Removing"
                    ? `Removing ${plural(stage.attempted, "worktree")}…`
                    : "Moving their branches to the Trash…",
                ),
            retry &&
              h.p(
                `Removed ${plural(stage.progress.removed, "worktree")}. Check Activity before trying again. You can delete any remaining branches later from Other branches.`,
              ),
            stage._tag === "Lost" &&
              h.p(
                `FleetFrog stopped hearing about this clean-up: ${stage.message} Check Activity for what happened. Any branches left behind show under Other branches.`,
              ),
            stage._tag === "Done" &&
              h.p(
                uncertain
                  ? `The hub confirmed ${plural(stage.progress.removed, "worktree removal")} and ${plural(stage.deleted, "branch", "branches")} moved to the Trash.`
                  : `Removed ${plural(stage.progress.removed, "worktree")} and moved ${plural(stage.deleted, "branch", "branches")} to the Trash.`,
                !uncertain &&
                  (stage.progress.removed < stage.progress.attempted ||
                    stage.deleted < stage.progress.branches) &&
                  h.span.class("text-changes").children(" Some were skipped."),
              ),
            uncertain &&
              !busy(model) &&
              h.p
                .class("text-changes")
                .children(
                  "Some results are unknown. Check the repository, Other branches and the Trash.",
                ),
            done &&
              h.a
                .attr("href", AppRoute.Activity.href({ search: { batch: stage.batchId } }))
                .class("inline-block text-accent-text underline-offset-2 hover:underline")
                .children("View in Activity"),
            h.p.attr("role", "status").class("text-danger").children(error?.message),
            h.div.class("flex justify-end gap-3").children(
              stage._tag === "Reviewing" &&
                Button(h, { disabled: pending, onPress: Message.Closed() }).children("Cancel"),
              stage._tag === "Reviewing" &&
                Button(h, {
                  tone: "danger",
                  disabled: pending || review.runs === null,
                  onPress: Message.Submitted(),
                }).children(
                  pending ? "Starting…" : `Remove ${plural(review.count, "worktree")} and branches`,
                ),
              retry && Button(h, { onPress: Message.Closed() }).children("Close"),
              retry && Button(h, { onPress: Message.RetriedDeletion() }).children("Try again"),
              done && Button(h, { onPress: Message.Closed() }).children("Done"),
            ),
          ),
        ],
      });
    },
  })
  .pipe(Component.provide([InspectWorktrees.layer, StartBatch.layer, WaitForBatch.layer]));
