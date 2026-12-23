import { createServer } from "node:http";

import { NodeFileSystem } from "@effect/platform-node";
import { Duration, Effect, Layer } from "effect";
import { HttpServer, HttpServerResponse } from "effect/http";

import { nodeServer } from "../http/nodeServer.ts";
import { listenOnServeSocket } from "../http/serveSocket.ts";
import { HubConfig } from "../hubConfig.ts";

const page = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="color-scheme" content="light dark" />
    <title>FleetFrog is starting</title>
    <style>
      body {
        display: grid;
        place-content: center;
        min-height: 100dvh;
        margin: 0;
        padding: 1.5rem;
        box-sizing: border-box;
        font: 1rem/1.6 system-ui, sans-serif;
      }
      main {
        max-width: 32rem;
      }
    </style>
  </head>
  <body>
    <main>
      <h1>FleetFrog is starting</h1>
      <p>
        After an upgrade, the hub updates its data before the dashboard opens. This can take several
        minutes. This page will open the dashboard when it's ready.
      </p>
      <p>
        Leave the hub running. If it stops, start it again. Nothing is lost, and the update runs
        from the beginning. If this page stays open much longer, check the hub's log.
      </p>
    </main>
    <script>
      setInterval(async () => {
        try {
          const { status } = await fetch(location.href, { cache: "no-store" });

          if (status < 500) {
            location.reload();
          }
        } catch {}
      }, 2000);
    </script>
  </body>
</html>
`;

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
