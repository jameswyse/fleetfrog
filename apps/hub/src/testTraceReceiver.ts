import { createServer } from "node:http";

import { NodeHttpServer } from "@effect/platform-node";
import { ConfigProvider, Effect, Layer, Schema } from "effect";
import { HttpServerRequest, HttpServerResponse } from "effect/http";

import { HubTracing } from "./hubTracing.ts";

const Span = Schema.Struct({
  traceId: Schema.String,
  spanId: Schema.String,
  parentSpanId: Schema.optional(Schema.String),
  name: Schema.String,
  status: Schema.Struct({ code: Schema.Finite }),
  attributes: Schema.Array(
    Schema.Struct({
      key: Schema.Literal("db.client.connection.wait_time_ms"),
      value: Schema.Struct({ doubleValue: Schema.Finite }),
    }),
  ),
  events: Schema.Tuple([]),
  links: Schema.Tuple([]),
});

const ScopeSpans = Schema.Struct({ spans: Schema.Array(Span) });
const ResourceSpans = Schema.Struct({ scopeSpans: Schema.Array(ScopeSpans) });

const decodeBatch = Schema.decodeSync(
  Schema.fromJsonString(Schema.Struct({ resourceSpans: Schema.Array(ResourceSpans) })),
);

export function readSpans(bodies: readonly string[]) {
  return bodies.flatMap((body) =>
    decodeBatch(body).resourceSpans.flatMap((resource) =>
      resource.scopeSpans.flatMap((scope) => scope.spans),
    ),
  );
}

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

  const tracing = HubTracing.pipe(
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
