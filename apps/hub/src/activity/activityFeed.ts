import {
  Context,
  DateTime,
  Duration,
  Effect,
  Layer,
  PubSub,
  Schedule,
  Schema,
  Stream,
} from "effect";

import { ActivityPage, activityRetentionDays } from "@fleetfrog/protocol/domain/activity";

import { outliveFailures } from "../persistence/repeatInBackground.ts";
import { ActivityStore } from "./activityStore.ts";
import { AuditLog } from "./auditLog.ts";

import type { BatchNotFound } from "@fleetfrog/protocol/dashboard/rpcs";
import type {
  ActivityFilter,
  BatchDetail,
  BatchId,
  RunsSnapshot,
} from "@fleetfrog/protocol/domain/activity";

import type { StorageError } from "../persistence/storageFailure.ts";
import type { ActivityReader, RunReader } from "./activityStore.ts";

const samePage = Schema.toEquivalence(ActivityPage);
const pruneInterval = Duration.hours(6);

export class ActivityFeed extends Context.Service<
  ActivityFeed,
  {
    readonly invalidate: Effect.Effect<void>;
    readonly changes: Stream.Stream<void>;
    readonly watchRuns: (reader: RunReader) => Stream.Stream<RunsSnapshot, StorageError>;
    readonly watchActivity: (query: {
      readonly reader: ActivityReader;
      readonly filter: ActivityFilter;
      readonly limit: number;
      readonly before?: DateTime.Utc;
    }) => Stream.Stream<ActivityPage, StorageError>;
    readonly watchBatch: (
      batchId: BatchId,
      reader: RunReader,
    ) => Stream.Stream<BatchDetail, StorageError | BatchNotFound>;
  }
>()("fleetfrog/ActivityFeed") {
  static readonly layer = Layer.effect(this)(
    Effect.gen(function* () {
      const store = yield* ActivityStore;
      const audit = yield* AuditLog;
      const invalidations = yield* PubSub.sliding<void>(1);
      const invalidate = PubSub.publish(invalidations, undefined).pipe(Effect.asVoid);

      const runsChanged = Stream.fromPubSub(invalidations);
      const activityChanged = Stream.merge(runsChanged, Stream.fromPubSub(audit.changes));

      const onChange = <A, E>(changes: Stream.Stream<void>, read: Effect.Effect<A, E>) =>
        Stream.merge(Stream.succeed(undefined), changes).pipe(
          Stream.throttle({ cost: () => 1, units: 1, duration: "500 millis", strategy: "shape" }),
          Stream.mapEffect(() => read),
        );

      const pruneExpiredActivity = DateTime.now.pipe(
        Effect.map(DateTime.subtract({ days: activityRetentionDays })),
        Effect.flatMap(store.prune),
        Effect.andThen(invalidate),
      );

      yield* outliveFailures(pruneExpiredActivity, "Removing old activity").pipe(
        Effect.repeat(Schedule.spaced(pruneInterval)),
        Effect.forkScoped,
      );

      return {
        invalidate,
        changes: activityChanged,
        watchRuns: (reader) =>
          onChange(
            runsChanged,
            Effect.all({
              activeBatches: store.activeBatches(reader),
              active: store.activeRuns(reader),
              latest: store.latestRuns(reader),
            }),
          ).pipe(Stream.withSpan("ActivityFeed.watchRuns")),
        watchActivity: (query) =>
          onChange(activityChanged, store.activity(query)).pipe(
            Stream.changesWith(samePage),
            Stream.withSpan("ActivityFeed.watchActivity"),
          ),
        watchBatch: (batchId, reader) =>
          onChange(runsChanged, store.batch(batchId, reader)).pipe(
            Stream.withSpan("ActivityFeed.watchBatch"),
          ),
      };
    }),
  );
}
