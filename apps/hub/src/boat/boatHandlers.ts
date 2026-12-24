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
import { readSandboxes } from "./boatApi.ts";
import { BoatReadings } from "./boatReadings.ts";
import { BoatStore } from "./boatStore.ts";

export const BoatHandlers = BoatRpcs.toLayer(
  Effect.gen(function* () {
    const store = yield* BoatStore;
    const readings = yield* BoatReadings;
    const sessions = yield* DashboardSessions;
    const audit = yield* AuditLog;
    const { demo } = yield* HubConfig;

    return {
      WatchBoat: () =>
        Stream.zipLatest(
          SubscriptionRef.changes(store.connection),
          SubscriptionRef.changes(readings),
        ).pipe(
          Stream.map(
            ([connection, { reading, failure }]) =>
              connection && { reading, failure: failure?.message ?? null },
          ),
        ),
      ConnectBoat: ({ key }, { headers }) =>
        Effect.gen(function* () {
          if (demo) {
            return yield* new BoatRejected({ message: "The demo can't connect to Boat." });
          }

          yield* readSandboxes(key).pipe(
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
