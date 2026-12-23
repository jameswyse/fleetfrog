import { NodeHttpClient } from "@effect/platform-node";
import { Effect, Schema } from "effect";
import { McpClient, McpProtocol, type McpSchema } from "effect/ai";
import { assert } from "ubqtest";

import { mcpPath } from "@fleetfrog/protocol/dashboard/clientApi";

export const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

export const connect = Effect.fnUntraced(function* (
  env: { readonly FLEETFROG_HUB_URL: string; readonly FLEETFROG_PROJECTS_TOKEN: string },
  protocol: Parameters<typeof McpClient.http>[0]["protocol"] = McpProtocol.v2026_07_28,
) {
  const transport = yield* McpClient.http({
    url: env.FLEETFROG_HUB_URL + mcpPath,
    protocol,
    headers: bearer(env.FLEETFROG_PROJECTS_TOKEN),
  });

  const client = yield* McpClient.make({ name: "test", version: "1" }).pipe(
    Effect.provideService(McpClient.Transport, transport),
  );

  const tools = yield* client.listTools();

  const call = (name: string, args: Schema.JsonObject = {}) => {
    const tool = tools.find((item) => item.name === name);
    assert(tool);

    return client.callTool({ tool, arguments: args });
  };

  return { tools, call, readResource: client.readResource };
}, Effect.provide(NodeHttpClient.layerFetch));

export const reply = (result: McpSchema.CallToolResult) => {
  const [content] = result.content;
  assert(content?.type === "text");

  return Schema.decodeSync(Schema.fromJsonString(Schema.JsonObject))(content.text);
};
