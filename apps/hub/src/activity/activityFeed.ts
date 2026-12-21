import { Context, DateTime, Duration, Effect, Layer, PubSub, Schedule, Stream } from "effect";
import { SqlClient } from "effect/sql";

import { activityRetentionDays } from "@fleetfrog/protocol/domain/activity";

import { diagnostic } from "../hubTracing.ts";
import { logStorageFailure } from "../persistence/storageFailure.ts";
import { ActivityStore } from "./activityStore.ts";

import type { BatchNotFound } from "@fleetfrog/protocol/dashboard/rpcs";
import type {
  ActivityFilter,
  Actor,
  ActivityPage,
  BatchDetail,
  BatchId,
  HubEvent,
  RunsSnapshot,
} from "@fleetfrog/protocol/domain/activity";

import type { StorageError } from "../persistence/storageFailure.ts";

const settleTime = Duration.millis(150);
const pruneInterval = Duration.hours(6);

export class ActivityFeed extends Context.Service<
  ActivityFeed,
  {
    readonly invalidate: Effect.Effect<void>;
    readonly recordEvent: (event: HubEvent, by: Actor) => Effect.Effect<void, StorageError>;
    readonly watchRuns: Stream.Stream<RunsSnapshot, StorageError>;
    readonly watchActivity: (query: {
      readonly filter: ActivityFilter;
      readonly limit: number;
    }) => Stream.Stream<ActivityPage, StorageError>;
    readonly watchBatch: (
      batchId: BatchId,
    ) => Stream.Stream<BatchDetail, StorageError | BatchNotFound>;
  }
>()("fleetfrog/ActivityFeed") {
  static readonly layer = Layer.effect(this)(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const store = yield* ActivityStore;
      const invalidations = yield* PubSub.sliding<void>(1);
      const invalidate = PubSub.publish(invalidations, undefined).pipe(Effect.asVoid);

      const onChange = <A, E>(read: Effect.Effect<A, E>) =>
        Stream.merge(Stream.succeed(undefined), Stream.fromPubSub(invalidations)).pipe(
          Stream.debounce(settleTime),
          Stream.mapEffect(() => read),
        );

      const pruneExpiredActivity = DateTime.now.pipe(
        Effect.map(DateTime.subtract({ days: activityRetentionDays })),
        Effect.flatMap(store.prune),
        Effect.andThen(invalidate),
        Effect.catchTag("SqlError", logStorageFailure),
      );

      yield* pruneExpiredActivity.pipe(
        Effect.repeat(Schedule.spaced(pruneInterval)),
        Effect.forkScoped,
      );

      return {
        invalidate,
        recordEvent: Effect.fn(
          "ActivityFeed.recordEvent",
          diagnostic("renameStep"),
        )((event, by) =>
          store.recordEvent(event, by).pipe(Effect.andThen(sql.afterCommit(invalidate))),
        ),
        watchRuns: onChange(
          Effect.all({
            activeBatches: store.activeBatches,
            active: store.activeRuns,
            latest: store.latestRuns,
          }),
        ),
        watchActivity: (query) =>
          onChange(store.activity(query)).pipe(Stream.withSpan("ActivityFeed.watchActivity")),
        watchBatch: (batchId) =>
          onChange(store.batch(batchId)).pipe(Stream.withSpan("ActivityFeed.watchBatch")),
      };
    }),
  );
}
