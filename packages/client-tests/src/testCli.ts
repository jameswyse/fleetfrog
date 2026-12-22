import { Effect, Scope } from "effect";
import { McpClient, McpProtocol } from "effect/ai";
import { FetchHttpClient } from "effect/http";
import { ChildProcess } from "effect/process";

import { mcpPath } from "@fleetfrog/protocol/dashboard/clientApi";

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
