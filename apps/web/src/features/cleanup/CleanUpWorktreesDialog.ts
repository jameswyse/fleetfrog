import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { AppRoute } from "#/app/routes.ts";
import { Button, Spinner } from "#/ui/Button.ts";
import { Dialog } from "#/ui/Dialog.ts";
import { folderName } from "#/ui/folderName.ts";
import { LineLoading } from "#/ui/Loading.ts";
import { plural } from "#/ui/plural.ts";
import { BatchId } from "@fleetfrog/protocol/domain/activity";
import { machineLabel } from "@fleetfrog/protocol/domain/fleet";

import { ready, submission } from "../actions/ActionForm.ts";
import { showsResult } from "../actions/shownResult.ts";
import { batchResults, StartBatch, startBatch } from "../actions/StartBatch.ts";
import { LiveBatch } from "../settings/auditLog/liveActivity.ts";
import { Inspections, InspectWorktrees } from "./InspectWorktrees.ts";
import { cleanUpLosses } from "./worktreeCleanUp.ts";
import { ReviewProps, worktreeReview } from "./worktreeReview.ts";

const Model = Schema.Struct({
  ...submission,
  uncertain: Schema.Boolean,
  batchId: Schema.NullOr(BatchId),
  attempted: Schema.Int,
  inspections: Inspections,
});

const Events = UiSchema.TaggedEnum({ Closed: {} });

const Message = UiSchema.TaggedEnum({
  ...batchResults,
  Inspected: { inspections: Inspections },
  Closed: {},
  Submitted: {},
});

function reviewList(
  h: Html.H<typeof Message.Type>,
  machine: string,
  { checks }: ReturnType<typeof worktreeReview>,
) {
  return [
    h.p(
      `Each worktree's folder is removed from ${machine}, and its branch moves to the Trash, where you can restore it until you empty it.`,
    ),
    h.p
      .attr("role", "status")
      .class("sr-only")
      .children(
        checks.some(({ check }) => check._tag === "Checking") &&
          h.span.class("appears-late").children("Checking worktrees…"),
      ),
    h.ul.class("max-h-[50vh] space-y-3 overflow-y-auto overscroll-contain").children(
      checks.map(({ worktree, check }) =>
        h.li
          .key(worktree.path)
          .class("space-y-0.5")
          .children(
            h.p
              .class("flex flex-wrap items-baseline gap-x-2")
              .children(
                h.span
                  .class("min-w-0 wrap-anywhere font-mono text-[0.8125rem] font-medium")
                  .children(worktree.branch),
                h.span
                  .class("min-w-0 wrap-anywhere text-xs text-ink-muted")
                  .children(folderName(worktree.path)),
              ),
            h.p
              .class("text-xs text-ink-muted")
              .children(
                check._tag === "Checking" && LineLoading(h, "Checking…"),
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
  queries: {
    detail: {
      query: LiveBatch,
      dropPrevious: true,
      args: ({ model }) => (model.batchId === null ? undefined : { batchId: model.batchId }),
    },
  },
})
  .make({
    init: ($) =>
      $.set({
        ...ready,
        uncertain: false,
        batchId: null,
        attempted: 0,
        inspections: new Map(),
      }).run(
        InspectWorktrees.make({ machineId: $.props.machine.id, worktrees: $.props.worktrees }).pipe(
          Command.map((inspections) => Message.Inspected({ inspections })),
        ),
      ),
    update: {
      Inspected: ($, { inspections }) => $.evolve({ inspections }),
      Closed: ($) => $.emit(Events.Closed()),
      Submitted: ($) => {
        if ($.model.pending || $.model.batchId !== null) {
          return $.model;
        }

        const { runs } = worktreeReview($.props, $.model.inspections);

        return runs === null
          ? $.model
          : $.evolve({
              pending: true,
              error: null,
              attempted: runs.length,
            }).run(startBatch({ _tag: "Targeted", runs }));
      },
      Started: ($, { batchId }) => $.evolve({ pending: false, batchId }),
      FailedToConfirm: ($, { error }) =>
        $.evolve({
          pending: false,
          error,
          uncertain: $.model.uncertain || error._tag === "HubRequestUnconfirmed",
        }),
    },
    view: (h, model) => {
      const { batchId, pending, error, attempted } = model;
      const review = worktreeReview(h.props, model.inspections);
      const query = h.queries.detail;
      const snapshot = AsyncResult.isSuccess(query) ? query.value : null;

      const finished =
        snapshot?._tag === "Ready" && snapshot.value.batch.finishedAt !== null
          ? snapshot.value
          : null;

      const retrying = snapshot?._tag === "Failed" && snapshot.retrying;

      const running =
        batchId !== null && finished === null && (snapshot?._tag !== "Failed" || retrying);

      const uncertain =
        model.uncertain || (finished !== null && finished.batch.counts.Interrupted > 0);

      const removed =
        finished?.runs.flatMap(({ run: { state } }) =>
          state._tag === "Finished" &&
          state.outcome._tag === "Succeeded" &&
          state.outcome.result._tag === "WorktreeRemoved"
            ? [state.outcome.result]
            : [],
        ) ?? [];

      const deleted = removed.filter((result) => result.branchDeleted).length;

      const title =
        batchId === null
          ? `Clean up ${plural(h.props.worktrees.length, "finished worktree")}?`
          : running
            ? "Cleaning up"
            : "Clean-up results";

      return Dialog(h, {
        key: "cleanup",
        open: true,
        title,
        dismissible: true,
        onClose: Message.Closed(),
        content: [
          h.div.class("space-y-4 text-sm").children(
            batchId === null && reviewList(h, machineLabel(h.props.machine), review),
            h.div
              .attrs({
                role: "status",
                ...(batchId !== null && snapshot?._tag !== "Failed" && showsResult(batchId)),
              })
              .children(
                running &&
                  h.p
                    .class("flex items-center gap-2")
                    .children(
                      Spinner(h),
                      retrying
                        ? "Can't check progress. Retrying… You can close this dialog and check the audit log later."
                        : `Removing ${plural(attempted, "worktree")}… You can close this dialog and check the audit log later.`,
                    ),
                snapshot?._tag === "Failed" &&
                  !retrying &&
                  h.p(
                    `FleetFrog stopped hearing about this clean-up. ${snapshot.message} Check the audit log for details.`,
                  ),
                finished !== null &&
                  h.p(
                    uncertain
                      ? `The hub confirmed ${plural(removed.length, "worktree removal")} and ${plural(deleted, "branch", "branches")} moved to the Trash.`
                      : `Removed ${plural(removed.length, "worktree")} and moved ${plural(deleted, "branch", "branches")} to the Trash.`,
                    !uncertain &&
                      removed.length < attempted &&
                      h.span
                        .class("text-changes")
                        .children(
                          " Some worktrees were not removed. Check the audit log for details.",
                        ),
                    deleted < removed.length &&
                      h.span
                        .class("text-changes")
                        .children(" Some branches stayed in the repository."),
                  ),
                uncertain &&
                  !running &&
                  h.p
                    .class("text-changes")
                    .children(
                      "Some results are unknown. Check the repository, Other branches and the Trash.",
                    ),
              ),
            batchId !== null &&
              h.a
                .attr("href", AppRoute.AuditLog.href({ search: { batch: batchId } }))
                .class("inline-block text-accent-text underline-offset-2 hover:underline")
                .children("View in the audit log"),
            h.p.attr("role", "status").class("text-danger").children(error?.message),
            h.div.class("flex flex-wrap justify-end gap-3").children(
              batchId === null &&
                Button(h, { onPress: Message.Closed() }).children(pending ? "Close" : "Cancel"),
              batchId === null &&
                Button(h, {
                  tone: "danger",
                  disabled: pending || review.runs === null,
                  onPress: Message.Submitted(),
                }).children(pending ? "Starting…" : `Remove ${plural(review.count, "worktree")}`),
              batchId !== null &&
                Button(h, { onPress: Message.Closed() }).children(running ? "Close" : "Done"),
            ),
          ),
        ],
      });
    },
  })
  .pipe(Component.provide([InspectWorktrees.layer, StartBatch.layer, LiveBatch.layer]));
