import { Array as Arr, Effect, Predicate, Queue, Schema, Stream } from "effect";
import { SecureRandom } from "effect/crypto";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { AppRoute } from "#/app/routes.ts";
import { Hub, HubRequestFailed } from "#/rpc/Hub.ts";
import { Button } from "#/ui/Button.ts";
import { plural } from "#/ui/plural.ts";
import { BatchId, type RunState } from "@fleetfrog/protocol/domain/activity";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { InspectionResult } from "@fleetfrog/protocol/domain/trash";

import { describeOutcome } from "../../actions/actionCopy.ts";
import { ready, submission } from "../../actions/ActionForm.ts";
import { showsResult } from "../../actions/shownResult.ts";
import { batchResults, StartBatch, startBatch } from "../../actions/StartBatch.ts";
import { inspectCheckout } from "../../cleanup/InspectCheckout.ts";
import { BatchCancellation, RunCancellation } from "../../settings/auditLog/CancelButton.ts";
import { LiveBatch } from "../../settings/auditLog/liveActivity.ts";
import { fileSize } from "../folderSize.ts";
import { Choice, reviewRun } from "./selection.ts";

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
  Closed: {},
});

const Completed = Schema.Struct({
  machineId: MachineId,
  path: Schema.String,
  builds: Schema.Boolean,
});
export type Completed = typeof Completed.Type;
export const reviewClosed = { submitted: Schema.Boolean, completed: Schema.Array(Completed) };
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

const folderKey = ({ machineId, path }: Pick<Choice, "machineId" | "path">) =>
  JSON.stringify([machineId, path]);

export function completedRow(state: RunState | undefined) {
  if (!state) {
    return { status: "", reason: null };
  }

  if (state._tag !== "Finished") {
    return { status: state._tag === "Running" ? "Running…" : "Waiting…", reason: null };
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

export const ReviewRemoval = Html.component({
  name: "ReviewRemoval",
  props: Schema.Struct({ items: choices, builds: Schema.Boolean }),
  model: Model,
  message: Message,
  events: Events,
  queries: {
    detail: {
      query: LiveBatch,
      dropPrevious: true,
      args: ({ model }) => (model.started ? { batchId: model.batchId } : undefined),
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
      Closed: ($) => {
        const detail = $.queries.detail;
        const completed: Completed[] = [];

        if (AsyncResult.isSuccess(detail) && detail.value._tag === "Ready") {
          for (const { run } of detail.value.value.runs) {
            if (run.state._tag === "Finished" && run.state.outcome._tag === "Succeeded") {
              completed.push({
                machineId: run.machineId,
                path: run.path,
                builds: run.request._tag === "ClearRebuildable",
              });
            }
          }
        }

        return $.emit(
          Events.Closed({
            submitted: $.model.started || $.model.pending,
            completed,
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
      Started: ($) => $.evolve({ started: true, pending: false }),
      FailedToConfirm: ($, { error }) =>
        $.evolve({ pending: false, error, started: error._tag === "HubRequestUnconfirmed" }),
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

        return {
          item,
          status:
            !builds && item.main === item.path
              ? "Move to Trash"
              : "Delete · ≈ " + fileSize(item.saving),
          reason: null,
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
      const bytes = remaining.reduce((sum, { item }) => sum + item.saving, 0);
      const counts = snapshot?._tag === "Ready" ? snapshot.value.batch.counts : null;

      const kept =
        items.length -
        approved.length +
        (counts ? counts.Cancelled + counts.MachineOffline + counts.Skipped : 0);

      const failed = counts?.Failed ?? 0;
      const unconfirmed = counts?.Interrupted ?? 0;
      const treeLabel = main ? "Delete and move to Trash" : "Delete " + plural(trees, "worktree");
      const label = builds ? "Delete build files" : trees ? treeLabel : "Move to Trash";

      const progress =
        snapshot?._tag === "Failed"
          ? snapshot.message
          : runs.length
            ? String(runs.filter(({ state }) => state._tag === "Finished").length) +
              " of " +
              String(runs.length) +
              " done"
            : "Checking progress…";

      const saving = bytes
        ? (finished ? " and freed about " : " and frees about ") + fileSize(bytes)
        : "";

      const summary = [
        builds &&
          remaining.length > 0 &&
          (finished
            ? "Removed build files from " + plural(remaining.length, "folder") + saving + "."
            : "Deletes the listed build folders permanently" +
              saving +
              ". You may need to reinstall dependencies or rebuild."),
        trees > 0 &&
          (finished
            ? "Removed " + plural(trees, "worktree") + saving + "."
            : "Deletes " +
              plural(trees, "worktree") +
              " permanently" +
              saving +
              ". Branches stay in the main copy."),
        main > 0 &&
          (finished ? "Moved " : "Moves ") +
            plural(main, "main copy", "main copies") +
            " to Trash. Space stays in use until you empty it.",
        kept > 0 && String(kept) + " kept.",
        failed > 0 && String(failed) + " failed.",
        unconfirmed > 0 && String(unconfirmed) + " unconfirmed.",
      ]
        .filter(Boolean)
        .join(" ");

      return h.section
        .attrs(started ? showsResult(batchId) : {})
        .class("mx-auto w-full max-w-3xl space-y-3 text-sm")
        .children(
          h.p
            .attr("role", "status")
            .class("text-base leading-relaxed tabular-nums")
            .children(waiting ? "Checking folders…" : started && !finished ? progress : summary),
          h.ul
            .attr("aria-label", "Selected folders")
            .class("divide-y divide-line rounded-xl border border-line bg-surface px-4")
            .children(
              shown.map(({ item, status: action, reason }) => {
                const run = byFolder.get(folderKey(item));

                return h.li
                  .key(item.id)
                  .class("space-y-1 py-3 wrap-anywhere")
                  .children(
                    h.div
                      .class("flex flex-wrap items-baseline justify-between gap-x-2 font-medium")
                      .children(
                        h.span.children(
                          item.machine,
                          " / ",
                          item.repo,
                          " · ",
                          item.target.branch ?? item.target.commit.slice(0, 8),
                        ),
                        h.span.class("text-[0.8125rem] tabular-nums").children(action),
                      ),
                    h.p
                      .class("font-mono text-xs whitespace-pre-wrap text-ink-muted")
                      .children(item.path),
                    item.folders.map((folder) =>
                      h.p
                        .key(folder.path)
                        .class("ps-3 font-mono text-xs whitespace-pre-wrap")
                        .children(folder.path + "/"),
                    ),
                    reason && h.p.class("text-changes").children(reason),
                    run && RunCancellation(h, run, item.path + " on " + item.machine),
                  );
              }),
            ),
          !waiting &&
            bytes > 0 &&
            remaining.some(({ item }) => item.mac) &&
            h.p
              .class("text-[0.8125rem] text-ink-muted")
              .children("On a Mac, Time Machine snapshots can hold space until they expire."),
          started &&
            h.a
              .attr("href", AppRoute.AuditLog.href({ search: { batch: batchId } }))
              .class(
                "inline-flex min-h-9 items-center font-medium text-accent-text hover:underline",
              )
              .children("View in the audit log"),
          error &&
            snapshot?._tag !== "Ready" &&
            h.p.attr("role", "alert").class("text-danger").children(error.message),
          h.div.class("flex flex-wrap items-center justify-end gap-2").children(
            BatchCancellation(h, batchId, runs),
            Button(h, { onPress: Message.Closed() }).children(
              finished ? "Back to list" : started || pending ? "Close" : "Back",
            ),
            !started &&
              (waiting > 0 || approved.length > 0) &&
              Button(h, {
                tone: "danger",
                disabled: pending || waiting > 0,
                onPress: Message.Submitted(),
              }).children(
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
