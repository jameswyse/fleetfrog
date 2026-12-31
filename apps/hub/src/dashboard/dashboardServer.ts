import { createServer } from "node:http";
import path from "node:path";

import { NodeFileSystem } from "@effect/platform-node";
import { ByteSize, Duration, Effect, FileSystem, Layer } from "effect";
import { HttpRouter } from "effect/http";

import { AuthRoutes } from "../auth/authRoutes.ts";
import { ClientServer } from "../client/clientServer.ts";
import { AllowedHosts } from "../http/allowedHosts.ts";
import { bodyLimit } from "../http/bodyLimit.ts";
import { CompressedResponses } from "../http/compressedResponses.ts";
import { HealthRoute } from "../http/healthRoute.ts";
import { nodeServer } from "../http/nodeServer.ts";
import { inlineScriptHashes, securityHeaders } from "../http/securityHeaders.ts";
import { listenOnServeSocket } from "../http/serveSocket.ts";
import { HubConfig } from "../hubConfig.ts";
import { withConnectionTiming } from "../hubTracing.ts";
import { MachineImageRoute } from "../machines/machineImageRoute.ts";
import { MobileRoutes } from "../mobile/mobileRoutes.ts";
import { BrowserPairingRoutes } from "../pairing/browserPairingRoutes.ts";
import { dashboardFiles } from "./dashboardFiles.ts";
import { DashboardSocket } from "./dashboardSocket.ts";
import { ServiceWorkerRoute } from "./serviceWorker.ts";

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

    const api = Layer.mergeAll(
      DashboardSocket,
      AuthRoutes,
      HealthRoute,
      MachineImageRoute,
      MobileRoutes,
      BrowserPairingRoutes,
      ServiceWorkerRoute,
      ClientServer,
      CompressedResponses,
      AllowedHosts,
      securityHeaders({ scriptHashes }),
      bodyLimit(maximumBodyBytes),
    );

    const routes = webRoot === null ? api : Layer.merge(api, dashboardFiles(webRoot));
    const server = createServer({ requestTimeout: longestUpload, headersTimeout: 60_000 });

    const dashboard = HttpRouter.serve(routes, {
      disableLogger: true,
      middleware: withConnectionTiming,
    }).pipe(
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
