import {
  Array,
  Cache,
  Context,
  Duration,
  Effect,
  Exit,
  Layer,
  Queue,
  Stream,
  SubscriptionRef,
} from "effect";

import { AgentSessions } from "../agents/agentSessions.ts";
import { AgentUpdates } from "../agents/agentUpdates.ts";
import { MachineGroupStore } from "../machines/machineGroupStore.ts";
import { MachineStore } from "../machines/machineStore.ts";
import { CleanupStore } from "../settings/cleanupStore.ts";
import { PollingStore } from "../settings/pollingStore.ts";
import { buildFleet } from "./buildFleet.ts";
import { CheckoutStore } from "./checkoutStore.ts";

import type { Fleet } from "@fleetfrog/protocol/domain/fleet";

import type { StorageError } from "../persistence/storageFailure.ts";

export class FleetFeed extends Context.Service<
  FleetFeed,
  {
    readonly invalidate: Effect.Effect<void>;
    readonly current: Effect.Effect<Fleet, StorageError>;
    readonly watch: Stream.Stream<Fleet, StorageError>;
  }
>()("fleetfrog/FleetFeed") {
  static readonly layer = Layer.effect(this)(
    Effect.gen(function* () {
      const machines = yield* MachineStore;
      const groups = yield* MachineGroupStore;
      const checkouts = yield* CheckoutStore;
      const sessions = yield* AgentSessions;
      const agentUpdates = yield* AgentUpdates;
      const polling = yield* PollingStore;
      const cleanup = yield* CleanupStore;

      const read = Effect.all({
        machines: machines.all,
        groups: groups.all,
        online: sessions.online,
        hubVersion: Effect.succeed(agentUpdates.targetVersion),
        updates: SubscriptionRef.get(agentUpdates.updates),
        polling: SubscriptionRef.get(polling.settings),
        cleanup: SubscriptionRef.get(cleanup.settings),
      }).pipe(
        Effect.bind("checkouts", (sources) =>
          Effect.forEach(sources.machines, ({ id }) => checkouts.onMachine(id), {
            concurrency: 4,
          }).pipe(Effect.map(Array.flatten)),
        ),
        Effect.map(buildFleet),
      );

      const cache = yield* Cache.makeWith(() => read, {
        capacity: 1,
        timeToLive: (exit) => (Exit.isSuccess(exit) ? Duration.infinity : Duration.zero),
      });

      const current = Cache.get(cache, undefined);
      const invalidations = yield* Queue.sliding<void>(1);
      const changes = yield* SubscriptionRef.make(0);

      const invalidate = Cache.invalidate(cache, undefined).pipe(
        Effect.andThen(Queue.offer(invalidations, undefined)),
        Effect.asVoid,
      );

      yield* Stream.fromQueue(invalidations).pipe(
        Stream.throttle({ cost: () => 1, units: 1, duration: "150 millis", strategy: "shape" }),
        Stream.runForEach(() => SubscriptionRef.update(changes, (n) => n + 1)),
        Effect.forkScoped,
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
        current,
        invalidate,
        watch: SubscriptionRef.changes(changes).pipe(
          Stream.mapEffect(() => current),
          Stream.changesWith((previous, next) => previous === next),
        ),
      };
    }),
  );
}
