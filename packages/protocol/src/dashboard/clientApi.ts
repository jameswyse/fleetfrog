import { Effect, Layer } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import { RpcClient, RpcSerialization } from "effect/rpc";

import { ClientRpcs } from "./clientRpcs.ts";

import type { Headers } from "effect/http";

export const clientPath = "/client";
export const mcpPath = "/mcp";

export function makeClient({
  url,
  headers,
  response = "stream",
}: {
  readonly url: string;
  readonly headers: Headers.Input;
  readonly response?: "stream" | "complete";
}) {
  const protocol = RpcClient.layerProtocolHttp({
    url: url + clientPath,
    transformClient: (client) =>
      HttpClient.mapRequest(client, HttpClientRequest.setHeaders(headers)),
  }).pipe(
    Layer.updateService(HttpClient.HttpClient, (client) =>
      response === "complete" ? HttpClient.filterStatusOk(client) : client,
    ),
    Layer.provide([
      Layer.succeed(RpcSerialization.RpcSerialization, {
        ...RpcSerialization.makeNdjson({ maxBufferSize: 128 * 1024 * 1024 }),
        includesFraming: response === "stream",
      }),
      FetchHttpClient.layer,
    ]),
  );

  return RpcClient.make(ClientRpcs, { flatten: true }).pipe(
    Effect.provide(protocol),
    Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
  );
}

export type Client = Effect.Success<ReturnType<typeof makeClient>>;
