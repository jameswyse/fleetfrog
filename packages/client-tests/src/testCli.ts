import path from "node:path";

import { NodeHttpServer } from "@effect/platform-node";
import { Context, Effect, Layer, Schema, Scope } from "effect";
import { McpClient, McpProtocol, McpServer } from "effect/ai";
import {
  FetchHttpClient,
  HttpRouter,
  HttpServer,
  HttpServerRequest,
  HttpServerResponse,
  type Headers,
} from "effect/http";
import { ChildProcess } from "effect/process";

import { clientTools, mcpServer } from "@fleetfrog/client-tools/mcpTools";
import {
  clientPath,
  makeClient as makeRpcClient,
  mcpPath,
} from "@fleetfrog/protocol/dashboard/clientApi";

import type { setup } from "@fleetfrog/hub/testHistory";

export const cliPath = path.resolve("../../apps/agent/dist/fleetfrog");

const signedOut = { FLEETFROG_CONFIG_DIR: "/nonexistent" };

export const cliProcess = (
  args: readonly string[],
  { env, ...options }: ChildProcess.CommandOptions = {},
) => ChildProcess.make(cliPath, args, { ...options, env: { ...signedOut, ...env } });

const makeClient = (transport: typeof McpClient.Transport.Service) =>
  McpClient.make({ name: "test", version: "1" }).pipe(
    Effect.provideService(McpClient.Transport, transport),
  );

export const connect = Effect.fnUntraced(function* (env: Record<string, string>) {
  const transportScope = yield* Scope.fork(yield* Scope.Scope, "parallel");

  const transport = yield* McpClient.stdio({
    command: cliProcess(["mcp"], { env }),
    protocol: McpProtocol.v2025_11_25,
  }).pipe(Scope.provide(transportScope));

  return yield* makeClient(transport);
});

type Reader = Effect.Success<typeof setup>["reader"];

export const connectToHub = Effect.fnUntraced(function* (env: Reader["env"]) {
  const transport = yield* McpClient.http({
    url: env.FLEETFROG_HUB_URL + mcpPath,
    protocol: McpProtocol.v2025_11_25,
    headers: { authorization: `Bearer ${env.FLEETFROG_TOKEN}` },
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

  const mcp = McpServer.layerHttp({
    ...mcpServer,
    version: "1",
    path: mcpPath,
    protocols: [McpProtocol.v2026_07_28, McpProtocol.v2025_11_25],
    allowSubscriptions: false,
    registrations: clientTools(
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const origin = "http://" + (request.headers.host ?? "127.0.0.1");
        const headers = { authorization: request.headers.authorization ?? "" };
        const client = yield* makeRpcClient({ url: origin, response: "complete", headers });

        return { client, origin };
      }),
    ),
  });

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
    HttpRouter.serve(Layer.mergeAll(route, extraRoutes, mcp), { disableLogger: true }).pipe(
      Layer.provideMerge(NodeHttpServer.layerTest),
    ),
  );

  return {
    FLEETFROG_HUB_URL: HttpServer.formatAddress(
      Context.get(context, HttpServer.HttpServer).address,
    ),
    FLEETFROG_TOKEN: token,
  };
});

const ToolRequest = Schema.Struct({
  id: Schema.Int,
  params: Schema.Struct({ name: Schema.String }),
});

export const laterHub = Effect.fnUntraced(function* (
  answers: Readonly<Record<string, Schema.JsonObject>>,
) {
  const token = crypto.randomUUID();

  const route = HttpRouter.add(
    "POST",
    mcpPath,
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;

      if (request.headers.authorization !== "Bearer " + token) {
        return HttpServerResponse.empty({ status: 401 });
      }

      const { id, params } = yield* HttpServerRequest.schemaBodyJson(ToolRequest).pipe(
        Effect.orDie,
      );

      const value = answers[params.name];

      return HttpServerResponse.jsonUnsafe({
        jsonrpc: "2.0",
        id,
        result: {
          structuredContent: value,
          content: [{ type: "text", text: JSON.stringify(value) }],
        },
      });
    }),
  );

  const context = yield* Layer.build(
    HttpRouter.serve(route, { disableLogger: true }).pipe(
      Layer.provideMerge(NodeHttpServer.layerTest),
    ),
  );

  return {
    FLEETFROG_HUB_URL: HttpServer.formatAddress(
      Context.get(context, HttpServer.HttpServer).address,
    ),
    FLEETFROG_TOKEN: token,
  };
});
