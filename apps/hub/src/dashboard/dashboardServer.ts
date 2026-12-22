import { createServer } from "node:http";
import path from "node:path";

import { NodeFileSystem } from "@effect/platform-node";
import { ByteSize, Duration, Effect, FileSystem, Layer, Option } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse, HttpStaticServer } from "effect/http";
import { RpcSerialization, RpcServer } from "effect/rpc";

import { DashboardRpcs } from "@fleetfrog/protocol/dashboard/rpcs";

import { AuthRoutes } from "../auth/authRoutes.ts";
import { DashboardAuthenticationLive } from "../auth/dashboardAuthenticationLive.ts";
import { DashboardSessions } from "../auth/dashboardSessions.ts";
import { ClientServer } from "../client/clientServer.ts";
import { bodyLimit } from "../http/bodyLimit.ts";
import { CompressedResponses } from "../http/compressedResponses.ts";
import { isCrossOrigin } from "../http/isCrossOrigin.ts";
import { nodeServer } from "../http/nodeServer.ts";
import { inlineScriptHashes, securityHeaders } from "../http/securityHeaders.ts";
import { listenOnServeSocket } from "../http/serveSocket.ts";
import { HubConfig } from "../hubConfig.ts";
import { MachineImageRoute } from "../machines/machineImageRoute.ts";
import { httpStorage } from "../persistence/storageFailure.ts";
import { DashboardHandlers } from "./dashboardHandlers.ts";

const dashboardProtocol = Layer.effect(RpcServer.Protocol)(
  Effect.gen(function* () {
    const { protocol, httpEffect } = yield* RpcServer.makeProtocolWithHttpEffectWebsocket;
    const router = yield* HttpRouter.HttpRouter;
    const sessions = yield* DashboardSessions;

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

        yield* sessions.connect(viewer.value, httpEffect);

        return HttpServerResponse.empty();
      }).pipe(httpStorage),
    );

    return protocol;
  }),
);

function dashboardFiles(root: string) {
  return Layer.mergeAll(
    HttpStaticServer.layer({ root, spa: true, cacheControl: "no-cache" }),
    HttpStaticServer.layer({
      root: path.join(root, "assets"),
      prefix: "/assets",
      cacheControl: "public, max-age=31536000, immutable",
    }),
  );
}

const maximumBodyBytes = ByteSize.kibibytes(64);
const longestUpload = Duration.toMillis(Duration.days(1));
const maximumMessageBytes = 4 * 1024 * 1024;

export const DashboardServer = Layer.unwrap(
  Effect.gen(function* () {
    const config = yield* HubConfig;
    const { webRoot } = config;
    const files = yield* FileSystem.FileSystem;

    const scriptHashes =
      webRoot === null
        ? []
        : inlineScriptHashes(yield* files.readFileString(path.join(webRoot, "index.html")));

    const rpc = RpcServer.layer(DashboardRpcs, { disableFatalDefects: true }).pipe(
      Layer.provide(dashboardProtocol),
      Layer.provide([DashboardHandlers, DashboardAuthenticationLive, RpcSerialization.layerJson]),
    );

    const api = Layer.mergeAll(
      rpc,
      AuthRoutes,
      MachineImageRoute,
      ClientServer,
      CompressedResponses,
      securityHeaders({ scriptHashes }),
      bodyLimit(maximumBodyBytes),
    );

    const routes = webRoot === null ? api : Layer.merge(api, dashboardFiles(webRoot));
    const server = createServer({ requestTimeout: longestUpload, headersTimeout: 60_000 });

    const dashboard = HttpRouter.serve(routes, { disableLogger: true }).pipe(
      Layer.provide(
        nodeServer(server, {
          port: config.dashboardPort,
          host: config.host ?? undefined,
          websocket: { maxPayload: maximumMessageBytes, perMessageDeflate: true },
        }),
      ),
    );

    return config.dashboardSocket === null
      ? dashboard
      : Layer.effectDiscard(listenOnServeSocket(server, config.dashboardSocket)).pipe(
          Layer.provideMerge(dashboard),
        );
  }),
).pipe(Layer.provide(NodeFileSystem.layer));
