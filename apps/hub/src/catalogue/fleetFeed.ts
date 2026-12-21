import { Context, Duration, Effect, Layer, PubSub, Stream, SubscriptionRef } from "effect";

import { AgentSessions } from "../agents/agentSessions.ts";
import { AgentUpdates } from "../agents/agentUpdates.ts";
import { MachineStore } from "../machines/machineStore.ts";
import { CleanupStore } from "../settings/cleanupStore.ts";
import { IntegrationsStore } from "../settings/integrationsStore.ts";
import { PollingStore } from "../settings/pollingStore.ts";
import { T3CodeReleaseFeed } from "../t3Code/t3CodeReleaseFeed.ts";
import { T3CodeUpdates } from "../t3Code/t3CodeUpdates.ts";
import { buildFleet } from "./buildFleet.ts";
import { CheckoutStore } from "./checkoutStore.ts";

import type { Fleet } from "@fleetfrog/protocol/domain/fleet";

import type { StorageError } from "../persistence/storageFailure.ts";

const settleTime = Duration.millis(150);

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
      const checkouts = yield* CheckoutStore;
      const sessions = yield* AgentSessions;
      const agentUpdates = yield* AgentUpdates;
      const t3CodeUpdates = yield* T3CodeUpdates;
      const t3CodeReleaseFeed = yield* T3CodeReleaseFeed;
      const polling = yield* PollingStore;
      const integrations = yield* IntegrationsStore;
      const cleanup = yield* CleanupStore;
      const invalidations = yield* PubSub.sliding<void>(1);

      const current = Effect.all({
        machines: machines.all,
        checkouts: checkouts.all,
        online: sessions.online,
        hubVersion: Effect.succeed(agentUpdates.targetVersion),
        updates: SubscriptionRef.get(agentUpdates.updates),
        t3CodeUpdates: SubscriptionRef.get(t3CodeUpdates.updates),
        t3CodeReleases: SubscriptionRef.get(t3CodeReleaseFeed.releases),
        polling: SubscriptionRef.get(polling.settings),
        integrations: SubscriptionRef.get(integrations.settings),
        cleanup: SubscriptionRef.get(cleanup.settings),
      }).pipe(Effect.map(buildFleet));

      return {
        invalidate: PubSub.publish(invalidations, undefined).pipe(Effect.asVoid),
        current,
        watch: Stream.mergeAll(
          [
            Stream.fromPubSub(invalidations),
            sessions.changes.pipe(Stream.as(undefined)),
            SubscriptionRef.changes(agentUpdates.updates).pipe(Stream.as(undefined)),
            SubscriptionRef.changes(t3CodeUpdates.updates).pipe(Stream.as(undefined)),
            SubscriptionRef.changes(t3CodeReleaseFeed.releases).pipe(Stream.as(undefined)),
            SubscriptionRef.changes(polling.settings).pipe(Stream.as(undefined)),
            SubscriptionRef.changes(integrations.settings).pipe(Stream.as(undefined)),
            SubscriptionRef.changes(cleanup.settings).pipe(Stream.as(undefined)),
          ],
          { concurrency: "unbounded" },
        ).pipe(
          Stream.debounce(settleTime),
          Stream.mapEffect(() => current),
        ),
      };
    }),
  );
}
