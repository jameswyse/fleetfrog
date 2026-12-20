import { createServer } from "node:http";

import { NodeHttpServer } from "@effect/platform-node";
import { ConfigProvider, Effect, Layer } from "effect";
import { HttpServerRequest, HttpServerResponse } from "effect/http";

import { DashboardTracing } from "./dashboardTracing.ts";

export const traceReceiver = Effect.gen(function* () {
  const server = yield* NodeHttpServer.make(createServer, { host: "127.0.0.1", port: 0 });
  const bodies: string[] = [];

  yield* server.serve(
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      bodies.push(yield* request.text);

      return HttpServerResponse.empty();
    }),
  );

  if (server.address._tag === "UnixPathAddress") {
    return yield* Effect.die(new Error("Expected TCP"));
  }

  const port = String(server.address.port);

  const tracing = DashboardTracing.pipe(
    Layer.provide(
      ConfigProvider.layer(
        ConfigProvider.fromUnknown({
          FLEETFROG_TRACE_PORT: port,
          OTEL_RESOURCE_ATTRIBUTES: "tool=private-result",
        }),
      ),
    ),
  );

  return { bodies, port, tracing };
});
