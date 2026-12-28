import { Effect, Layer, Option } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { RpcSerialization, RpcServer } from "effect/rpc";

import { DashboardRpcs } from "@fleetfrog/protocol/dashboard/rpcs";

import { DashboardAuthenticationLive } from "../auth/dashboardAuthenticationLive.ts";
import { DashboardSessions } from "../auth/dashboardSessions.ts";
import { isCrossOrigin } from "../http/isCrossOrigin.ts";
import { httpStorage } from "../persistence/storageFailure.ts";
import { DashboardAddresses } from "./dashboardAddresses.ts";
import { DashboardHandlers } from "./dashboardHandlers.ts";

const dashboardProtocol = Layer.effect(RpcServer.Protocol)(
  Effect.gen(function* () {
    const { protocol, httpEffect } = yield* RpcServer.makeProtocolWithHttpEffectWebsocket;
    const router = yield* HttpRouter.HttpRouter;
    const sessions = yield* DashboardSessions;
    const addresses = yield* DashboardAddresses;

    yield* router.add(
      "GET",
      "/rpc",
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;

        if (isCrossOrigin(request)) {
          return HttpServerResponse.text("Cross-origin connections are not accepted.", {
            status: 403,
          });
        }

        const viewer = yield* sessions.optionalViewer(request.headers);

        if (Option.isNone(viewer)) {
          return HttpServerResponse.text("Sign in first.", { status: 401 });
        }

        yield* addresses.remember(viewer.value, request.headers);
        yield* sessions.connect(viewer.value, httpEffect);

        return HttpServerResponse.empty();
      }).pipe(httpStorage),
    );

    return protocol;
  }),
);

export const DashboardSocket = RpcServer.layer(DashboardRpcs, { disableFatalDefects: true }).pipe(
  Layer.provide(dashboardProtocol),
  Layer.provide([DashboardHandlers, DashboardAuthenticationLive, RpcSerialization.layerJson]),
);
