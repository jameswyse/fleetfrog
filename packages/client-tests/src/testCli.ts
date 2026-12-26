import { NodeHttpServer } from "@effect/platform-node";
import { Context, Effect, Layer, Schema, Scope } from "effect";
import { McpClient, McpProtocol } from "effect/ai";
import {
  FetchHttpClient,
  HttpRouter,
  HttpServer,
  HttpServerRequest,
  HttpServerResponse,
  type Headers,
} from "effect/http";
import { ChildProcess } from "effect/process";

import { clientPath, mcpPath } from "@fleetfrog/protocol/dashboard/clientApi";

import type { setup } from "@fleetfrog/hub/testHistory";

export const cliPath = "../../apps/cli/dist/fleetfrog-cli.mjs";

const makeClient = (transport: typeof McpClient.Transport.Service) =>
  McpClient.make({ name: "test", version: "1" }).pipe(
    Effect.provideService(McpClient.Transport, transport),
  );

export const connect = Effect.fnUntraced(function* (env: Record<string, string>) {
  const transportScope = yield* Scope.fork(yield* Scope.Scope, "parallel");

  const transport = yield* McpClient.stdio({
    command: ChildProcess.make(process.execPath, [cliPath, "mcp"], { env }),
    protocol: McpProtocol.v2025_11_25,
  }).pipe(Scope.provide(transportScope));

  return yield* makeClient(transport);
});

type Reader = Effect.Success<typeof setup>["reader"];

export const connectToHub = Effect.fnUntraced(function* (env: Reader["env"]) {
  const transport = yield* McpClient.http({
    url: env.FLEETFROG_HUB_URL + mcpPath,
    protocol: McpProtocol.v2025_11_25,
    headers: { authorization: `Bearer ${env.FLEETFROG_PROJECTS_TOKEN}` },
  });

  return yield* makeClient(transport);
}, Effect.provide(FetchHttpClient.layer));

export const reply = (requestId: number, exit: unknown) =>
  HttpServerResponse.text(JSON.stringify({ _tag: "Exit", requestId, exit }) + "\n", {
    contentType: "application/x-ndjson",
  });

export const success = (requestId: number, value: unknown) =>
  reply(requestId, { _tag: "Success", value });

const Request = Schema.Struct({
  id: Schema.Int,
  tag: Schema.String,
  payload: Schema.Record(Schema.String, Schema.Unknown),
});

export const serve = Effect.fnUntraced(function* (
  respond: (
    body: typeof Request.Type,
    headers: Headers.Headers,
  ) => HttpServerResponse.HttpServerResponse,
  extraRoutes: Layer.Layer<never, never, HttpRouter.HttpRouter> = Layer.empty,
) {
  const token = crypto.randomUUID();

  const route = HttpRouter.add(
    "POST",
    clientPath,
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;

      if (request.headers.authorization !== `Bearer ${token}`) {
        return HttpServerResponse.empty({ status: 403 });
      }

      const body = yield* HttpServerRequest.schemaBodyJson(Request).pipe(Effect.orDie);

      return respond(body, request.headers);
    }),
  );

  const context = yield* Layer.build(
    HttpRouter.serve(Layer.merge(route, extraRoutes), { disableLogger: true }).pipe(
      Layer.provideMerge(NodeHttpServer.layerTest),
    ),
  );

  return {
    FLEETFROG_HUB_URL: HttpServer.formatAddress(
      Context.get(context, HttpServer.HttpServer).address,
    ),
    FLEETFROG_PROJECTS_TOKEN: token,
  };
});
