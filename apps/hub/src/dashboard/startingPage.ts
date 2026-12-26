import { createServer } from "node:http";

import { NodeFileSystem } from "@effect/platform-node";
import { Duration, Effect, Layer } from "effect";
import { HttpServer, HttpServerResponse } from "effect/http";

import { hubHeader, hubStarting } from "@fleetfrog/protocol/dashboard/hubHeader";
import { mayTakeMinutes, takingLong } from "@fleetfrog/protocol/dashboard/waitingScreen";

import { nodeServer } from "../http/nodeServer.ts";
import { listenOnServeSocket } from "../http/serveSocket.ts";
import { HubConfig } from "../hubConfig.ts";
import { waitingPage } from "./waitingPage.ts";

const page = waitingPage({
  title: "FleetFrog is starting",
  status: mayTakeMinutes,
  stillWaiting: takingLong,
});

const starting = HttpServerResponse.text(page, {
  status: 503,
  contentType: "text/html; charset=utf-8",
  headers: {
    [hubHeader]: hubStarting,
    "cache-control": "no-store",
    connection: "close",
    "retry-after": "5",
  },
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
