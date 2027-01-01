import { Array as Arr, Effect, Predicate, Queue, Schedule, Schema, Stream } from "effect";
import { SecureRandom } from "effect/crypto";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { CircleCheck, CircleDashed, CircleX, TriangleAlert } from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { MachineIcons, Hub, HubRequestFailed } from "#/rpc/Hub.ts";
import { Button, Spinner } from "#/ui/Button.ts";
import { Icon } from "#/ui/Icon.ts";
import { MachineLabel } from "#/ui/machineIcons/MachineLabel.ts";
import { plural } from "#/ui/plural.ts";
import {
  type ActionBatch,
  type BatchDetail,
  BatchId,
  type RunState,
} from "@fleetfrog/protocol/domain/activity";
import { InspectionResult } from "@fleetfrog/protocol/domain/trash";

import { describeOutcome } from "../../actions/actionCopy.ts";
import { ready, submission } from "../../actions/ActionForm.ts";
import { progressClasses } from "../../actions/RunActivity.ts";
import { rememberResult, showsResult } from "../../actions/shownResult.ts";
import { batchResults, StartBatch, startBatch } from "../../actions/StartBatch.ts";
import { brokenClones } from "../../cleanup/borrowingClones.ts";
import { inspectCheckout } from "../../cleanup/InspectCheckout.ts";
import { BatchCancellation, RunCancellation } from "../../settings/auditLog/CancelButton.ts";
import { LiveBatch } from "../../settings/auditLog/liveActivity.ts";
import { fileSize } from "../folderSize.ts";
import { Choice, Completed, reviewRun } from "./selection.ts";
import { stepLabel } from "./stepCount.ts";

const choices = Schema.Array(Choice);
const inspections = Schema.Array(Schema.NullOr(InspectionResult));

export function checkFolders(
  items: readonly Choice[],
  inspect: (item: Choice) => Effect.Effect<InspectionResult>,
) {
  return Stream.callback<typeof inspections.Type>((queue) =>
    Effect.gen(function* () {
      const groups = Map.groupBy(items.entries(), ([, item]) => item.machineId);
      const results: Array<InspectionResult | null> = items.map(() => null);
      yield* Effect.forEach(
        groups.values(),
        (group) =>
          Stream.fromIterable(group).pipe(
            Stream.mapEffect(
              ([index, item]) => inspect(item).pipe(Effect.map((result) => ({ index, result }))),
              { concurrency: 2, unordered: true },
            ),
            Stream.timeout("30 seconds"),
            Stream.runForEach(({ index, result }) => {
              results[index] = result;

              return Queue.offer(queue, results.slice());
            }),
          ),
        { concurrency: "unbounded", discard: true },
      );

      if (results.includes(null)) {
        const timeout = InspectionResult.cases.Failed.make({
          message: "The check took too long. Try this folder separately.",
        });

        yield* Queue.offer(
          queue,
          results.map((result) => result ?? timeout),
        );
      }

      yield* Queue.end(queue);
    }),
  ).pipe(
    Stream.groupedWithin(32, "150 millis"),
    Stream.filter(Arr.isArrayNonEmpty),
    Stream.map((group) => Arr.lastNonEmpty(group)),
  );
}

export class CheckFolders extends Command.Service<CheckFolders>()("web/CheckFolders", {
  args: { items: choices },
  success: inspections,
  stream: true,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Hub,
      (hub) =>
        ({ items }) =>
          checkFolders(items, (item) =>
            inspectCheckout(hub, {
              ...(item.folders.length > 0 && { localOnly: true }),
              machineId: item.machineId,
              path: item.main,
              worktree: item.main === item.path ? null : item.path,
            }),
          ),
    ),
  );
}

const Message = UiSchema.TaggedEnum({
  ...batchResults,
  Checked: { results: inspections },
  Submitted: {},
  ShowedResult: {},
  Closed: {},
});

export const reviewClosed = {
  submitted: Schema.Boolean,
  completed: Schema.Array(Completed),
  watch: Schema.NullOr(BatchId),
};

const folderKey = ({ machineId, path }: Pick<Choice, "machineId" | "path">) =>
  JSON.stringify([machineId, path]);

function successes(detail: BatchDetail, items: readonly Completed[]) {
  const paths = new Set(
    detail.runs.flatMap(({ run }) =>
      run.state._tag === "Finished" && run.state.outcome._tag === "Succeeded"
        ? [folderKey(run)]
        : [],
    ),
  );

  return items.filter((item) => paths.has(folderKey(item)));
}

export function settled(batch: Pick<ActionBatch, "finishedAt" | "counts">) {
  return batch.finishedAt !== null && batch.counts.Interrupted === 0;
}

export function awaitSubmission<A, E, R>(detail: Stream.Stream<A, E, R>) {
  return detail.pipe(
    Stream.retry(
      Schedule.spaced("2 seconds").pipe(
        Schedule.while(({ input }) => Predicate.isTagged(input, "BatchNotFound")),
      ),
    ),
  );
}

export class FollowCleanup extends Command.Service<FollowCleanup>()("web/FollowCleanup", {
  args: { batchId: BatchId, items: Schema.Array(Completed) },
  group: ["batchId"],
  success: Schema.Array(Completed),
  stream: true,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Hub,
      (hub) =>
        ({ batchId, items }) =>
          hub
            .watch((client) => awaitSubmission(client.WatchBatch({ batchId })))
            .pipe(
              Stream.filter((result) => result._tag === "Ready"),
              Stream.takeUntil(({ value }) => settled(value.batch)),
              Stream.map(({ value }) => successes(value, items)),
            ),
    ),
  );
}
const Events = UiSchema.TaggedEnum({ Closed: reviewClosed });

const Model = Schema.Struct({
  ...submission,
  batchId: BatchId,
  started: Schema.Boolean,
  results: Schema.NullOr(inspections),
});

function reviewed(items: readonly Choice[], results: (typeof Model.Type)["results"]) {
  return items.map((item, index) => ({
    item,
    run: reviewRun(item, results?.[index] ?? undefined),
  }));
}

export function completedRow(state: RunState | undefined) {
  if (!state) {
    return { status: "Waiting", reason: null };
  }

  if (state._tag !== "Finished") {
    return { status: state._tag === "Running" ? "Removing…" : "Waiting", reason: null };
  }

  const { outcome } = state;

  if (outcome._tag === "Succeeded") {
    return {
      status: "Removed",
      reason: outcome.result._tag === "Trashed" ? "Moved to Trash" : null,
    };
  }

  if (outcome._tag === "Interrupted") {
    return {
      status: "Unconfirmed",
      reason: "The agent disconnected. Check the audit log when it reconnects.",
    };
  }

  const text = describeOutcome(outcome);

  const kept =
    outcome._tag === "Skipped" || outcome._tag === "Cancelled" || outcome._tag === "MachineOffline";

  return { status: kept ? "Kept" : "Failed", reason: text.detail ?? text.summary };
}

const reviewHeading = Html.ref("Removal status", "h2");
export const focusProgress = HtmlCommand.focus(reviewHeading, () => Component.noop);

export const ReviewRemoval = Html.component({
  name: "ReviewRemoval",
  props: Schema.Struct({ items: choices, builds: Schema.Boolean, machines: MachineIcons.success }),
  model: Model,
  message: Message,
  events: Events,
  queries: {
    detail: {
      query: LiveBatch,
      dropPrevious: true,
      args: ({ model }) => (model.started ? { batchId: model.batchId } : undefined),
      onChange: (detail) =>
        AsyncResult.isSuccess(detail) &&
        detail.value._tag === "Ready" &&
        detail.value.value.batch.finishedAt !== null
          ? Message.ShowedResult()
          : undefined,
    },
  },
})
  .make({
    init: ($) => {
      const { items } = $.props;

      const state = $.set({
        ...ready,
        batchId: BatchId.make(SecureRandom.uuidV4Unsafe()),
        started: false,
        results: null,
      });

      return state.run(
        CheckFolders.make({ items }).pipe(Command.map((results) => Message.Checked({ results }))),
      );
    },
    update: {
      Checked: ($, { results }) => $.evolve({ results }),
      ShowedResult: ($) => $.run(rememberResult.make({ batchId: $.model.batchId })),
      Closed: ($) => {
        const detail = $.queries.detail;

        const batch =
          AsyncResult.isSuccess(detail) && detail.value._tag === "Ready"
            ? detail.value.value
            : null;

        const submitted = $.model.started || $.model.pending;

        return $.emit(
          Events.Closed({
            submitted,
            completed: batch ? successes(batch, $.props.items) : [],
            watch: submitted && (!batch || !settled(batch.batch)) ? $.model.batchId : null,
          }),
        );
      },
      Submitted: ($) => {
        const { batchId, pending, started, results } = $.model;

        if (pending || started || !results || results.includes(null)) {
          return $.model;
        }

        const runs = reviewed($.props.items, results).flatMap(({ run }) =>
          Predicate.isString(run) ? [] : [run],
        );

        if (new TextEncoder().encode(JSON.stringify(runs)).byteLength > 4 * 1024 * 1024 - 4096) {
          return $.evolve({
            error: new HubRequestFailed({
              message: "Too many paths to send together. Select fewer folders and try again.",
            }),
          });
        }

        return Arr.isReadonlyArrayNonEmpty(runs)
          ? $.evolve({ pending: true, error: null }).run(
              startBatch({ _tag: "CleanUp", batchId, runs }),
            )
          : $.model;
      },
      Started: ($) => $.evolve({ started: true, pending: false }).run(focusProgress),
      FailedToConfirm: ($, { error }) =>
        $.evolve({ pending: false, error, started: error._tag === "HubRequestUnconfirmed" }).run(
          focusProgress,
        ),
    },
    view: (h, model) => {
      const { items, builds } = h.props;
      const { results, pending, started, batchId, error } = model;
      const rows = reviewed(items, results);
      const approved = rows.filter(({ run }) => !Predicate.isString(run));
      const waiting = results?.filter((result) => result === null).length ?? items.length;
      const detail = h.queries.detail;
      const snapshot = AsyncResult.isSuccess(detail) ? detail.value : null;
      const finished = snapshot?._tag === "Ready" && snapshot.value.batch.finishedAt !== null;

      const runs = snapshot?._tag === "Ready" ? snapshot.value.runs.map(({ run }) => run) : [];
      const byFolder = new Map(runs.map((run) => [folderKey(run), run]));

      const shown = rows.map(({ item, run }, index) => {
        if (!results?.[index]) {
          return { item, status: "Checking…", reason: null };
        }

        if (Predicate.isString(run)) {
          return { item, status: started ? "Kept" : "Keep", reason: run };
        }

        if (started) {
          return { item, ...completedRow(byFolder.get(folderKey(item))?.state) };
        }

        const result = results[index];

        const ignored =
          result._tag === "WorktreeInspected" && !builds ? result.inspection.ignored : null;

        let warning = null;

        if (!builds && result._tag === "Inspected" && result.inspection.borrowingClones) {
          warning = brokenClones(result.inspection.borrowingClones, "Trash");
        }

        if (ignored?.total) {
          const names = ignored.items
            .slice(0, 3)
            .map(({ path }) => path)
            .join(", ");

          const examples = names ? ", including " + names : "";
          warning =
            ignored.total === 1 && names
              ? "Also deletes the ignored file " + names + "."
              : "Also deletes " + plural(ignored.total, "ignored file") + examples + ".";
        }

        return {
          item,
          status: !builds && item.main === item.path ? "Move to Trash" : "Delete",
          reason: null,
          warning,
        };
      });

      const remaining = started
        ? approved.filter(({ item }) => {
            const state = byFolder.get(folderKey(item))?.state;

            return state?._tag === "Finished" && state.outcome._tag === "Succeeded";
          })
        : approved;

      const main = builds ? 0 : remaining.filter(({ item }) => item.main === item.path).length;
      const trees = builds ? 0 : remaining.length - main;
      const buildFolders = remaining.reduce((sum, { item }) => sum + item.folders.length, 0);
      const bytes = remaining.reduce((sum, { item }) => sum + item.saving, 0);
      const counts = snapshot?._tag === "Ready" ? snapshot.value.batch.counts : null;

      const kept =
        items.length -
        approved.length +
        (counts ? counts.Cancelled + counts.MachineOffline + counts.Skipped : 0);

      const failed = counts?.Failed ?? 0;
      const unconfirmed = counts?.Interrupted ?? 0;

      const treeLabel = main
        ? "Delete " + String(trees) + " and move " + String(main) + " to Trash"
        : "Delete " + plural(trees, "worktree");

      const label = builds
        ? "Delete " + plural(buildFolders, "build folder")
        : trees
          ? treeLabel
          : "Move " + plural(main, "main copy", "main copies") + " to Trash";

      const done = runs.filter(({ state }) => state._tag === "Finished").length;
      const running = runs.filter(({ state }) => state._tag === "Running").length;
      const active = started && !finished;
      const onlyTrees = !builds && items.every((item) => item.path !== item.main);
      const noun = onlyTrees ? "worktree" : "folder";
      const saving = bytes ? " and frees about " + fileSize(bytes) : "";

      const summary = [
        builds &&
          remaining.length &&
          "Deletes " +
            plural(buildFolders, "build folder") +
            " permanently" +
            saving +
            ". You may need to reinstall dependencies or rebuild.",
        trees > 0 &&
          "Deletes " +
            plural(trees, "worktree") +
            " permanently" +
            saving +
            ". Branches stay in the main copy.",
        main > 0 &&
          "Moves " +
            plural(main, "main copy", "main copies") +
            " to Trash. Space stays in use until you empty it.",
        kept > 0 && String(kept) + " kept.",
      ]
        .filter(Boolean)
        .join(" ");

      const outcomes = [
        builds
          ? "Cleared build files from " + plural(remaining.length, "folder")
          : plural(remaining.length, noun) + " removed",
        failed > 0 && String(failed) + " failed",
        kept > 0 && String(kept) + " kept",
        unconfirmed > 0 && String(unconfirmed) + " unconfirmed",
        active && running > 0 && String(running) + " running",
        active && runs.length > done + running && String(runs.length - done - running) + " waiting",
      ]
        .filter(Boolean)
        .join(" · ");

      const removing = builds
        ? "Clearing build files"
        : onlyTrees
          ? "Removing worktrees"
          : "Removing folders";

      const title = finished
        ? outcomes
        : active
          ? removing
          : "Review " + plural(items.length, noun);

      let description = waiting ? "Checking folders…" : summary;

      if (finished) {
        description = bytes ? "Freed about " + fileSize(bytes) + "." : "";
      } else if (started) {
        description =
          snapshot?._tag === "Failed"
            ? snapshot.message
            : runs.length
              ? outcomes
              : "Checking progress…";
      }

      const columns = started
        ? "md:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_14rem]"
        : "md:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_9rem_9rem]";

      return h.section
        .attrs(started ? showsResult(batchId) : {})
        .class("flex w-full flex-1 flex-col space-y-4 text-sm")
        .children(
          h.div
            .attr("role", "status")
            .class("space-y-1.5 tabular-nums")
            .children(
              h.div.class("flex flex-wrap items-center justify-between gap-2").children(
                h.h2
                  .ref(reviewHeading)
                  .attr("tabindex", "-1")
                  .class("flex items-center gap-2 text-xl font-semibold")
                  .children(active && Spinner(h, "text-accent-text", "size-5"), title),
                !started && stepLabel(h, 3),
                active &&
                  runs.length > 0 &&
                  h.span
                    .class("font-medium text-accent-text")
                    .children(String(done) + " of " + String(runs.length) + " finished"),
              ),
              h.p.class("text-ink-muted empty:hidden").children(description),
              active &&
                runs.length > 0 &&
                h.progress
                  .attrs({
                    max: String(runs.length),
                    value: String(done),
                    "aria-label": "Removal progress",
                  })
                  .class(
                    progressClasses,
                    "w-full [--sync:var(--accent)] [--sync-soft:var(--accent-soft)]",
                  ),
            ),
          h.div.class("overflow-hidden rounded-xl border border-line bg-surface").children(
            h.div
              .attr("aria-hidden", "true")
              .class(
                "hidden gap-4 border-b border-line bg-fill-hover px-4 py-2 font-medium text-ink-muted md:grid",
                columns,
              )
              .children(
                h.span.children(onlyTrees ? "Worktree" : "Folder"),
                h.span.children("Machine"),
                !started && h.span.class("text-end").children("Estimated saving"),
                h.span.class("text-end").children(started ? "Status" : "Action"),
              ),
            h.ul.attr("aria-label", "Selected folders").children(
              shown.map(({ item, status, reason, warning }) => {
                const run = byFolder.get(folderKey(item));
                const removed = status === "Removed";
                const failedRow = status === "Failed";

                return h.li
                  .key(item.id)
                  .class(
                    "grid grid-cols-[1fr_auto] items-center gap-x-4 gap-y-1 px-4 py-3 wrap-anywhere",
                    "max-xs:flex max-xs:flex-col max-xs:items-start max-xs:px-2",
                    failedRow && "bg-danger-soft",
                    columns,
                  )
                  .children(
                    h.div.class("min-w-0 max-md:contents md:space-y-1").children(
                      h.p
                        .class("font-medium")
                        .children(
                          h.strong.class("font-semibold").children(item.repo),
                          " / ",
                          item.target.branch ?? item.target.commit.slice(0, 8),
                        ),
                      h.p
                        .class(
                          "font-mono text-xs whitespace-pre-wrap text-ink-muted max-md:col-span-full",
                        )
                        .children(item.path),
                      item.folders.map((folder) =>
                        h.p
                          .key(folder.path)
                          .class("ps-3 font-mono text-xs whitespace-pre-wrap max-md:col-span-full")
                          .children(folder.path + "/"),
                      ),
                      warning &&
                        h.p
                          .class(
                            "flex items-start gap-1.5 whitespace-pre-wrap text-changes max-md:col-span-full",
                          )
                          .children(Icon(h, TriangleAlert, "mt-0.5 size-4 shrink-0"), warning),
                      reason &&
                        h.p
                          .class(
                            "max-md:col-span-full",
                            failedRow ? "text-danger" : removed ? "text-clean" : "text-changes",
                          )
                          .children(reason),
                    ),
                    h.span.class("text-ink-muted max-md:col-start-1 max-md:row-start-2").children(
                      MachineLabel(h, {
                        key: item.id,
                        id: item.machineId,
                        machines: h.props.machines,
                        name: item.machine,
                      }),
                    ),
                    !started &&
                      h.span
                        .class(
                          "text-end tabular-nums max-md:col-start-2 max-md:row-start-2 max-md:text-ink-muted",
                        )
                        .children(
                          h.span.class("sr-only").children("Estimated saving "),
                          item.saving ? fileSize(item.saving) : "—",
                        ),
                    h.div
                      .class(
                        "flex flex-wrap items-center justify-end gap-1.5 font-medium max-md:col-start-2 max-md:row-start-1 max-md:[&>div]:order-last max-md:[&>div]:basis-full",
                        removed && "text-clean",
                        failedRow && "text-danger",
                        status === "Removing…" && "text-accent-text",
                      )
                      .children(
                        run &&
                          run.state._tag !== "Running" &&
                          RunCancellation(h, run, item.path + " on " + item.machine),
                        removed && Icon(h, CircleCheck, "size-4"),
                        failedRow && Icon(h, CircleX, "size-4"),
                        status === "Removing…" && Spinner(h),
                        status === "Waiting" && Icon(h, CircleDashed, "size-4"),
                        h.span.children(status),
                      ),
                  );
              }),
            ),
          ),
          !waiting &&
            bytes > 0 &&
            remaining.some(({ item }) => item.mac) &&
            h.p
              .class("text-[0.8125rem] text-ink-muted")
              .children("On a Mac, Time Machine snapshots can hold space until they expire."),
          h.div
            .class(
              "bottom-actions mt-auto flex flex-wrap items-center justify-end gap-2 rounded-xl border border-line bg-surface-raised p-3",
            )
            .children(
              started &&
                h.a
                  .attr("href", AppRoute.AuditLog.href({ search: { batch: batchId } }))
                  .class(
                    "me-auto inline-flex min-h-9 items-center font-medium text-accent-text hover:underline max-md:min-h-11",
                  )
                  .children("View in the audit log"),
              error &&
                snapshot?._tag !== "Ready" &&
                h.p.attr("role", "alert").class("text-danger").children(error.message),
              (active || pending) &&
                h.span.class("text-ink-muted").children("Closing keeps the cleanup running."),
              BatchCancellation(h, batchId, runs),
              Button(h, { tone: finished ? "primary" : "quiet", onPress: Message.Closed() })
                .key("close")
                .children(finished ? "Back to list" : started || pending ? "Close" : "Back"),
              !started &&
                (waiting > 0 || approved.length > 0) &&
                Button(h, {
                  tone: "danger",
                  className:
                    "enabled:bg-danger! enabled:text-surface! enabled:hover:brightness-110",
                  disabled: pending || waiting > 0,
                  onPress: Message.Submitted(),
                })
                  .key("submit")
                  .children(
                    pending
                      ? "Starting…"
                      : !waiting
                        ? label
                        : "Checking " +
                          String(items.length - waiting) +
                          " of " +
                          String(items.length) +
                          "…",
                  ),
            ),
        );
    },
  })
  .pipe(Component.provide([CheckFolders.layer, StartBatch.layer, LiveBatch.layer]));
