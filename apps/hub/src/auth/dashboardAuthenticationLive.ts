import { Context, Effect, Layer } from "effect";

import {
  Access,
  CurrentViewer,
  DashboardAuthentication,
  Forbidden,
  viewerRole,
} from "@fleetfrog/protocol/dashboard/rpcs";

import { traceRequest } from "../hubTracing.ts";
import { rpcStorage } from "../persistence/storageFailure.ts";
import { DashboardSessions } from "./dashboardSessions.ts";

export const DashboardAuthenticationLive = Layer.effect(DashboardAuthentication)(
  Effect.gen(function* () {
    const sessions = yield* DashboardSessions;

    return (effect, { headers, rpc, remoteParentSpan }) =>
      Effect.gen(function* () {
        const viewer = yield* sessions.viewer(headers);

        if (Context.get(rpc.annotations, Access) === "admin" && viewerRole(viewer) !== "admin") {
          return yield* new Forbidden();
        }

        return yield* Effect.provideService(effect, CurrentViewer, viewer);
      }).pipe(
        rpcStorage,
        Effect.annotateLogs({ rpc: rpc._tag }),
        traceRequest(rpc, remoteParentSpan),
      );
  }),
);
