import { Cache, Context, Duration, Effect, Exit, Layer, Stream, SubscriptionRef } from "effect";

import { AgentSessions } from "../agents/agentSessions.ts";
import { AgentUpdates } from "../agents/agentUpdates.ts";
import { MachineStore } from "../machines/machineStore.ts";
import { CleanupStore } from "../settings/cleanupStore.ts";
import { PollingStore } from "../settings/pollingStore.ts";
import { buildFleet } from "./buildFleet.ts";
import { CheckoutStore } from "./checkoutStore.ts";

import type { Fleet } from "@fleetfrog/protocol/domain/fleet";

import type { StorageError } from "../persistence/storageFailure.ts";

const settleTime = Duration.millis(150);

export class FleetFeed extends Context.Service<
  FleetFeed,
  {
    readonly invalidate: Effect.Effect<void>;
    readonly fresh: Effect.Effect<Fleet, StorageError>;
    readonly current: Effect.Effect<Fleet, StorageError>;
    readonly watch: Stream.Stream<Fleet, StorageError>;
  }
>()("fleetfrog/FleetFeed") {
  static readonly layer = Layer.effect(this)(
    Effect.gen(function* () {
      const machines = yield* MachineStore;
      const checkouts = yield* CheckoutStore;
      const sessions = yield* AgentSessions;
      const agentUpdates = yield* AgentUpdates;
      const polling = yield* PollingStore;
      const cleanup = yield* CleanupStore;

      const fresh = Effect.all({
        machines: machines.all,
        checkouts: checkouts.all,
        online: sessions.online,
        hubVersion: Effect.succeed(agentUpdates.targetVersion),
        updates: SubscriptionRef.get(agentUpdates.updates),
        polling: SubscriptionRef.get(polling.settings),
        cleanup: SubscriptionRef.get(cleanup.settings),
      }).pipe(Effect.map(buildFleet));

      const cache = yield* Cache.makeWith(() => fresh, {
        capacity: 1,
        timeToLive: (exit) => (Exit.isSuccess(exit) ? Duration.infinity : Duration.zero),
      });

      const current = Cache.get(cache, undefined);
      const invalidations = yield* SubscriptionRef.make(0);

      const invalidate = Cache.invalidate(cache, undefined).pipe(
        Effect.andThen(SubscriptionRef.update(invalidations, (n) => n + 1)),
      );

      yield* Stream.mergeAll(
        [
          sessions.changes.pipe(Stream.as(undefined)),
          SubscriptionRef.changes(agentUpdates.updates).pipe(Stream.as(undefined)),
          SubscriptionRef.changes(polling.settings).pipe(Stream.as(undefined)),
          SubscriptionRef.changes(cleanup.settings).pipe(Stream.as(undefined)),
        ],
        { concurrency: "unbounded" },
      ).pipe(
        Stream.runForEach(() => invalidate),
        Effect.forkScoped,
      );

      return {
        fresh,
        current,
        invalidate,
        watch: SubscriptionRef.changes(invalidations).pipe(
          Stream.debounce(settleTime),
          Stream.mapEffect(() => current),
        ),
      };
    }),
  );
}
