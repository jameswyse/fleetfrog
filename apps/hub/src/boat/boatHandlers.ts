import { Effect, Stream, SubscriptionRef } from "effect";

import {
  BoatRejected,
  BoatRpcs,
  Forbidden,
  isSignedInAdmin,
} from "@fleetfrog/protocol/dashboard/rpcs";

import { AuditLog } from "../activity/auditLog.ts";
import { DashboardSessions } from "../auth/dashboardSessions.ts";
import { dashboardActor } from "../dashboard/dashboardActor.ts";
import { HubConfig } from "../hubConfig.ts";
import { rpcStorage } from "../persistence/storageFailure.ts";
import { BoatReadings } from "./boatReadings.ts";
import { BoatStore } from "./boatStore.ts";
import { checkBoatKey } from "./readSandboxes.ts";
import { SandboxesPlaceStore } from "./sandboxesPlaceStore.ts";

export const BoatHandlers = BoatRpcs.toLayer(
  Effect.gen(function* () {
    const store = yield* BoatStore;
    const readings = yield* BoatReadings;
    const sandboxes = yield* SandboxesPlaceStore;
    const sessions = yield* DashboardSessions;
    const audit = yield* AuditLog;
    const { demo } = yield* HubConfig;

    return {
      WatchBoat: () =>
        Stream.zipLatestAll(
          SubscriptionRef.changes(store.connection),
          SubscriptionRef.changes(readings),
          SubscriptionRef.changes(sandboxes.before),
        ).pipe(
          Stream.map(
            ([connection, { reading, failure }, before]) =>
              connection && { reading, failure: failure?.message ?? null, before },
          ),
        ),
      ConnectBoat: ({ key }, { headers }) =>
        Effect.gen(function* () {
          if (demo) {
            return yield* new BoatRejected({ message: "The demo can't connect to Boat." });
          }

          yield* checkBoatKey(key).pipe(
            Effect.mapError(({ message }) => new BoatRejected({ message })),
          );

          return yield* store.save(
            () => ({ key }),
            Effect.fnUntraced(function* () {
              if (!isSignedInAdmin(yield* sessions.viewer(headers, "write"))) {
                return yield* new Forbidden();
              }

              return yield* audit.record({ _tag: "BoatConnected" }, yield* dashboardActor);
            }),
          );
        }).pipe(rpcStorage),
      PlaceSandboxes: ({ before }) => sandboxes.place(before).pipe(rpcStorage),
      DisconnectBoat: () =>
        store
          .save(
            () => null,
            Effect.fnUntraced(function* (previous) {
              if (previous !== null) {
                yield* audit.record({ _tag: "BoatDisconnected" }, yield* dashboardActor);
              }
            }),
          )
          .pipe(rpcStorage),
    };
  }),
);
