import { Effect, Equal, Stream, SubscriptionRef } from "effect";

import { TailscaleRpcs } from "@fleetfrog/protocol/dashboard/rpcs";

import { FleetFeed } from "../catalogue/fleetFeed.ts";
import { changeConnections } from "../connections/changeConnections.ts";
import { adminChange } from "../dashboard/adminChange.ts";
import { MachineStore } from "../machines/machineStore.ts";
import { rpcStorage, streamStorage } from "../persistence/storageFailure.ts";
import { TailscaleReadings } from "./tailscaleReadings.ts";
import { tailscaleStatus } from "./tailscaleStatus.ts";
import { changeIgnoredDevices, TailscaleStore } from "./tailscaleStore.ts";

export const TailscaleHandlers = TailscaleRpcs.toLayer(
  Effect.gen(function* () {
    const store = yield* TailscaleStore;
    const readings = yield* TailscaleReadings;
    const machines = yield* MachineStore;
    const feed = yield* FleetFeed;
    const connectionsEdit = yield* changeConnections;
    const record = yield* adminChange;

    return {
      WatchTailscale: () =>
        Stream.zipLatestAll(
          SubscriptionRef.changes(store.connection),
          SubscriptionRef.changes(readings),
          feed.watch("admin"),
        ).pipe(
          Stream.mapEffect(([settings, latest]) =>
            settings === null
              ? Effect.succeed(null)
              : Effect.map(machines.tailscaleNodes, (paired) =>
                  tailscaleStatus(settings, latest, paired),
                ),
          ),
          Stream.changesWith((before, after) => Equal.equals(before, after)),
          streamStorage,
        ),
      ConnectTailscale: ({ clientSecret }, { headers }) =>
        connectionsEdit(record(headers))
          .connectTailscale(clientSecret)
          .pipe(
            Effect.flatMap(({ save }) => save),
            rpcStorage,
          ),
      DisconnectTailscale: (_, { headers }) =>
        connectionsEdit(record(headers)).disconnectTailscale().pipe(rpcStorage),
      ChangeIgnoredTailscaleDevices: (change) =>
        store
          .save(
            (settings) => changeIgnoredDevices(settings, change),
            () => Effect.void,
          )
          .pipe(rpcStorage),
    };
  }),
);
