import { Array as Arr, DateTime, Effect, Equal, Schedule, Stream, SubscriptionRef } from "effect";
import { SqlClient } from "effect/sql";

import { actionBlocker } from "@fleetfrog/protocol/domain/actionAvailability";
import { fleetFrog, maximumBatchRuns } from "@fleetfrog/protocol/domain/activity";
import { trashKeptUntil, type TrashDays } from "@fleetfrog/protocol/domain/automation";

import { ActivityStore } from "../activity/activityStore.ts";
import { deletingArchiveSources } from "../agents/sharedArchives.ts";
import { FleetFeed } from "../catalogue/fleetFeed.ts";
import { traceJob } from "../hubTracing.ts";
import { outliveFailures } from "../persistence/repeatInBackground.ts";
import { isStorageError, logStorageFailure } from "../persistence/storageFailure.ts";
import { AutomationStore } from "../settings/automationStore.ts";
import { ActionDispatcher } from "./actionDispatcher.ts";

const daysBetweenTries = 30;

export const emptyOldTrash = Effect.fnUntraced(
  function* (emptyTrashDays: TrashDays) {
    const feed = yield* FleetFeed;
    const activity = yield* ActivityStore;
    const dispatcher = yield* ActionDispatcher;
    const now = yield* DateTime.now;
    const { machines } = yield* feed.current("admin");

    const old = machines
      .filter((machine) => actionBlocker(machine, "Purge") === null)
      .flatMap((machine) => machine.trash.map((trashed) => ({ machine, trashed })))
      .filter(({ machine, trashed }) => {
        const keptUntil = trashKeptUntil(trashed, machine, { emptyTrashDays });

        return keptUntil !== null && DateTime.isLessThanOrEqualTo(keptUntil, now);
      });

    if (old.length === 0) {
      return;
    }

    const deleting = yield* deletingArchiveSources(yield* SqlClient.SqlClient);

    const tried = yield* activity.triedToPurge(
      old.map(({ trashed }) => trashed.id),
      DateTime.subtract(now, { days: daysBetweenTries }),
    );

    const runs = old
      .filter(
        ({ machine, trashed }) =>
          !deleting(machine.id, trashed.originalPath) && !tried.has(trashed.id),
      )
      .toSorted((left, right) => DateTime.Order(left.trashed.trashedAt, right.trashed.trashedAt))
      .slice(0, maximumBatchRuns)
      .map(({ machine, trashed }) => ({
        machineId: machine.id,
        request: { _tag: "Purge" as const, target: { _tag: "Checkout" as const, id: trashed.id } },
      }));

    if (Arr.isArrayNonEmpty(runs)) {
      yield* dispatcher.start({ _tag: "Targeted", runs }, fleetFrog);
    }
  },
  Effect.catchTag(
    ["MachineNotFound", "RepositoryNotFound", "NothingToRun", "NoCloneSource"],
    () => Effect.void,
  ),
);

const stopEmptying = Effect.gen(function* () {
  const activity = yield* ActivityStore;
  const dispatcher = yield* ActionDispatcher;

  const started = (yield* activity.activeBatches({ role: "admin" })).filter(
    ({ kind, requestedBy }) => kind === "Purge" && Equal.equals(requestedBy, fleetFrog),
  );

  yield* Effect.forEach(
    started,
    ({ id }) => dispatcher.cancel({ _tag: "Batch", batchId: id }, "admin"),
    { discard: true },
  ).pipe(Effect.catchTag("Forbidden", Effect.die));
});

const emptyTrashAfter = (days: TrashDays | null) =>
  stopEmptying.pipe(
    traceJob("Trash.stopEmptying"),
    Effect.tapError(logStorageFailure),
    Effect.retry({ schedule: Schedule.spaced("5 seconds"), while: isStorageError }),
    Effect.orDie,
    Effect.andThen(
      days === null
        ? Effect.void
        : outliveFailures(emptyOldTrash(days), "Emptying the trash").pipe(
            Effect.repeat(Schedule.spaced("1 minute")),
          ),
    ),
  );

export const keepTrashEmptied = AutomationStore.use(({ settings }) =>
  SubscriptionRef.changes(settings).pipe(
    Stream.map(({ emptyTrashDays }) => emptyTrashDays),
    Stream.changes,
    Stream.switchMap((days) => Stream.fromEffect(emptyTrashAfter(days))),
    Stream.runDrain,
  ),
);
