import { Effect, Equal, Stream, SubscriptionRef } from "effect";

import {
  Forbidden,
  isSignedInAdmin,
  TailscaleRejected,
  TailscaleRpcs,
} from "@fleetfrog/protocol/dashboard/rpcs";

import { AuditLog } from "../activity/auditLog.ts";
import { DashboardSessions } from "../auth/dashboardSessions.ts";
import { FleetFeed } from "../catalogue/fleetFeed.ts";
import { dashboardActor } from "../dashboard/dashboardActor.ts";
import { HubConfig } from "../hubConfig.ts";
import { MachineStore } from "../machines/machineStore.ts";
import { rpcStorage, streamStorage } from "../persistence/storageFailure.ts";
import { checkClientSecret } from "./tailscaleApi.ts";
import { TailscaleReadings } from "./tailscaleReadings.ts";
import { tailscaleStatus } from "./tailscaleStatus.ts";
import { changeIgnoredDevices, TailscaleStore } from "./tailscaleStore.ts";

export const TailscaleHandlers = TailscaleRpcs.toLayer(
  Effect.gen(function* () {
    const store = yield* TailscaleStore;
    const readings = yield* TailscaleReadings;
    const machines = yield* MachineStore;
    const feed = yield* FleetFeed;
    const sessions = yield* DashboardSessions;
    const audit = yield* AuditLog;
    const { demo } = yield* HubConfig;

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
        Effect.gen(function* () {
          if (demo) {
            return yield* new TailscaleRejected({
              message: "The demo can't connect to Tailscale.",
            });
          }

          yield* checkClientSecret(clientSecret).pipe(
            Effect.mapError(({ message }) => new TailscaleRejected({ message })),
          );

          return yield* store.save(
            (settings) => ({ clientSecret, ignored: settings?.ignored ?? [] }),
            Effect.fnUntraced(function* (previous) {
              if (!isSignedInAdmin(yield* sessions.viewer(headers, "write"))) {
                return yield* new Forbidden();
              }

              return yield* audit.record(
                { _tag: "TailscaleConnected", ...(previous !== null && { replaced: true }) },
                yield* dashboardActor,
              );
            }),
          );
        }).pipe(rpcStorage),
      DisconnectTailscale: () =>
        store
          .save(
            () => null,
            Effect.fnUntraced(function* (previous) {
              if (previous !== null) {
                yield* audit.record({ _tag: "TailscaleDisconnected" }, yield* dashboardActor);
              }
            }),
          )
          .pipe(rpcStorage),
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
