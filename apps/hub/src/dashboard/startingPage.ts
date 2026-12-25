import { createServer } from "node:http";

import { NodeFileSystem } from "@effect/platform-node";
import { Duration, Effect, Layer } from "effect";
import { HttpServer, HttpServerResponse } from "effect/http";

import { nodeServer } from "../http/nodeServer.ts";
import { listenOnServeSocket } from "../http/serveSocket.ts";
import { HubConfig } from "../hubConfig.ts";
import { waitingPage } from "./waitingPage.ts";

const page = waitingPage({
  title: "FleetFrog is starting",
  status: "After an upgrade, this can take a few minutes.",
  stillWaiting: "Still going. If it seems stuck, check the hub's log.",
});

const starting = HttpServerResponse.text(page, {
  status: 503,
  contentType: "text/html; charset=utf-8",
  headers: { "cache-control": "no-store", connection: "close", "retry-after": "5" },
});

export const StartingPage = Layer.unwrap(
  HubConfig.useSync(({ dashboardPort, dashboardSocket, host }) => {
    const server = createServer();

    const served = HttpServer.serve(Effect.succeed(starting)).pipe(
      Layer.provideMerge(
        nodeServer(server, {
          port: dashboardPort,
          host: host ?? undefined,
          shutdownGrace: Duration.millis(100),
          websocket: { maxPayload: 1024 },
        }),
      ),
    );

    return dashboardSocket === null
      ? served
      : Layer.effectDiscard(listenOnServeSocket(server, dashboardSocket)).pipe(
          Layer.provideMerge(served),
        );
  }),
).pipe(Layer.provide(NodeFileSystem.layer));
