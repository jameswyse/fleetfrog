import { Context, Effect, Layer } from "effect";

import {
  Access,
  CurrentViewer,
  DashboardAuthentication,
  Forbidden,
  isSignedInAdmin,
  NotSignedIn,
  viewerRole,
} from "@fleetfrog/protocol/dashboard/rpcs";

import { SocketAuthenticationLive } from "../client/clientAuthenticationLive.ts";
import { traceRequest } from "../hubTracing.ts";
import { rpcStorage } from "../persistence/storageFailure.ts";
import { DashboardSessions } from "./dashboardSessions.ts";

import type { Viewer } from "@fleetfrog/protocol/dashboard/rpcs";
import type { Role } from "@fleetfrog/protocol/domain/user";

function mayUse(viewer: Viewer, access: Role | "signedInAdmin") {
  return (
    access === "user" ||
    isSignedInAdmin(viewer) ||
    (access === "admin" && viewerRole(viewer) === "admin")
  );
}

const ViewerAuthenticationLive = Layer.effect(DashboardAuthentication)(
  Effect.gen(function* () {
    const sessions = yield* DashboardSessions;

    return (effect, { headers, rpc, remoteParentSpan }) =>
      Effect.gen(function* () {
        const viewer = yield* sessions.viewer(headers);

        const expected = headers["x-fleetfrog-owner"];

        if (
          expected !== undefined &&
          expected !== (viewer._tag === "SignedIn" ? viewer.userId : "open")
        ) {
          return yield* new NotSignedIn();
        }

        if (!mayUse(viewer, Context.get(rpc.annotations, Access))) {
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

export const DashboardAuthenticationLive = Layer.merge(
  ViewerAuthenticationLive,
  SocketAuthenticationLive,
);
