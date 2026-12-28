import { Array as Arr, Effect, Predicate, Queue, Schema, Stream } from "effect";
import { SecureRandom } from "effect/crypto";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { AppRoute } from "#/app/routes.ts";
import { Hub, HubRequestFailed } from "#/rpc/Hub.ts";
import { Button } from "#/ui/Button.ts";
import { Dialog } from "#/ui/Dialog.ts";
import { plural } from "#/ui/plural.ts";
import { BatchId } from "@fleetfrog/protocol/domain/activity";
import { InspectionResult } from "@fleetfrog/protocol/domain/trash";

import { ready, submission } from "../../actions/ActionForm.ts";
import { batchResults, StartBatch, startBatch } from "../../actions/StartBatch.ts";
import { inspectCheckout } from "../../cleanup/InspectCheckout.ts";
import { batchDetails } from "../../settings/auditLog/BatchDetailPanel.ts";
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

export const reviewClosed = { submitted: Schema.Boolean, cleared: Schema.Array(Schema.String) };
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
      const { builds, items } = $.props;

      const state = $.set({
        ...ready,
        batchId: BatchId.make(SecureRandom.uuidV4Unsafe()),
        started: false,
        results: builds ? [] : null,
      });

      return builds
        ? state
        : state.run(
            CheckFolders.make({ items }).pipe(
              Command.map((results) => Message.Checked({ results })),
            ),
          );
    },
    update: {
      Checked: ($, { results }) => $.evolve({ results }),
      Closed: ($) => {
        const detail = $.queries.detail;
        const cleared = new Set<string>();

        if ($.props.builds && AsyncResult.isSuccess(detail) && detail.value._tag === "Ready") {
          for (const { run } of detail.value.value.runs) {
            if (
              run.state._tag === "Finished" &&
              run.state.outcome._tag === "Succeeded" &&
              run.state.outcome.result._tag === "RebuildableCleared"
            ) {
              cleared.add(JSON.stringify([run.machineId, run.path]));
            }
          }
        }

        return $.emit(
          Events.Closed({
            submitted: $.model.started || $.model.pending,
            cleared: $.props.items
              .filter((item) => cleared.has(JSON.stringify([item.machineId, item.path])))
              .map((item) => item.id),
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
      const remaining = waiting ? rows : approved;
      const main = builds ? 0 : remaining.filter(({ item }) => item.main === item.path).length;
      const trees = builds ? 0 : remaining.length - main;
      const bytes = remaining.reduce((sum, { item }) => sum + item.saving, 0);
      const detail = h.queries.detail;
      const snapshot = AsyncResult.isSuccess(detail) ? detail.value : null;
      const finished = snapshot?._tag === "Ready" && snapshot.value.batch.finishedAt !== null;
      const close = Message.Closed();

      const treeLabel = main ? "Delete and move to Trash" : "Delete " + plural(trees, "worktree");
      const label = builds ? "Delete rebuildable files" : trees ? treeLabel : "Move to Trash";
      const progress = snapshot?._tag === "Failed" ? snapshot.message : "Checking progress…";
      const title = builds ? "Clear rebuildable files?" : "Review removal";

      return Dialog(h, {
        key: "review",
        open: true,
        onClose: close,
        title: started ? (finished ? "Clean-up results" : "Clean up") : title,
        content: [
          h.div.class("space-y-3 text-sm").children(
            started
              ? [
                  h.a
                    .attr("href", AppRoute.AuditLog.href({ search: { batch: batchId } }))
                    .class("font-medium text-accent-text hover:underline")
                    .children("View in the audit log"),
                  snapshot?._tag === "Ready"
                    ? batchDetails(h, snapshot.value)
                    : h.p.attr("role", "status").children(progress),
                  ...rows.map(
                    ({ item, run }) =>
                      Predicate.isString(run) &&
                      h.p
                        .key(item.id)
                        .class("wrap-anywhere text-ink-muted")
                        .children(
                          "Skipped before removal · ",
                          item.machine,
                          " · ",
                          item.path,
                          " · ",
                          run,
                        ),
                  ),
                ]
              : [
                  h.p
                    .class("font-semibold tabular-nums")
                    .attr("role", "status")
                    .children(
                      plural(remaining.length, "folder"),
                      " · ",
                      bytes ? "Estimated saving " + fileSize(bytes) : "No space freed now",
                      results &&
                        remaining.length < items.length &&
                        " · " + String(items.length - remaining.length) + " skipped",
                    ),
                  builds &&
                    h.p(
                      "Permanently delete the listed folders and their contents. You may need to reinstall dependencies or rebuild.",
                    ),
                  trees > 0 &&
                    h.p(
                      "Delete " +
                        plural(trees, "worktree") +
                        " permanently, including build files. Branches stay in the main copy.",
                    ),
                  main > 0 &&
                    h.p(
                      "Move " +
                        plural(main, "main copy", "main copies") +
                        " to Trash. Space stays in use until you empty it.",
                    ),
                  h.ul
                    .attrs({ tabindex: "0", "aria-label": "Selected folders" })
                    .class(
                      "max-h-[40dvh] divide-y divide-line overflow-y-auto overscroll-contain border-y border-line",
                    )
                    .children(
                      rows.map(({ item, run }, index) => {
                        const checking = !builds && !results?.[index];
                        const skipped = !checking && Predicate.isString(run);

                        const action =
                          !builds && item.main === item.path
                            ? "Trash"
                            : "Delete · ≈ " + fileSize(item.saving);

                        return h.li
                          .key(item.id)
                          .class("space-y-1 py-2 wrap-anywhere")
                          .children(
                            h.div
                              .class(
                                "flex flex-wrap items-baseline justify-between gap-x-2 font-medium",
                              )
                              .children(
                                h.span.children(
                                  item.machine,
                                  " / ",
                                  item.repo,
                                  " · ",
                                  item.target.branch ?? item.target.commit.slice(0, 8),
                                ),
                                h.span
                                  .class("text-[0.8125rem] tabular-nums")
                                  .children(checking ? "Checking…" : skipped ? "Skip" : action),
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
                            skipped && h.p.class("text-changes").children(run),
                          );
                      }),
                    ),
                  h.p
                    .class("text-[0.8125rem] text-ink-muted")
                    .children(
                      "The agent skips changed or busy folders.",
                      bytes > 0 &&
                        remaining.some(({ item }) => item.mac) &&
                        " On a Mac, Time Machine snapshots can hold space until they expire.",
                    ),
                ],
            error &&
              snapshot?._tag !== "Ready" &&
              h.p.attr("role", "alert").class("text-danger").children(error.message),
            h.div.class("flex flex-wrap items-center justify-end gap-2").children(
              Button(h, { onPress: close })
                .attr("autofocus", "")
                .children(
                  finished
                    ? "Done"
                    : started || pending || (!waiting && !approved.length)
                      ? "Close"
                      : "Cancel",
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
          ),
        ],
      });
    },
  })
  .pipe(Component.provide([CheckFolders.layer, StartBatch.layer, LiveBatch.layer]));
