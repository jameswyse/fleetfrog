import { NodeHttpClient } from "@effect/platform-node";
import { AjvJsonSchemaValidator } from "@modelcontextprotocol/client/validators/ajv";
import { Effect, Schema } from "effect";
import { McpClient, McpProtocol, type McpSchema } from "effect/ai";
import { assert } from "ubqtest";

import { mcpPath } from "@fleetfrog/protocol/dashboard/clientApi";

export const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

const validator = new AjvJsonSchemaValidator();

function checkAnswer(tool: McpSchema.Tool, result: McpSchema.CallToolResult) {
  if (result.isError) {
    assert.equal(result.structuredContent, undefined);
  } else if (tool.outputSchema) {
    const { valid, errorMessage } = validator.getValidator(tool.outputSchema)(
      result.structuredContent,
    );

    assert(valid, `${tool.name}: ${errorMessage}`);
  }
}

export const connect = Effect.fnUntraced(function* (
  env: { readonly FLEETFROG_HUB_URL: string; readonly FLEETFROG_TOKEN: string },
  protocol: Parameters<typeof McpClient.http>[0]["protocol"] = McpProtocol.v2026_07_28,
  clientName: string = "test",
) {
  const transport = yield* McpClient.http({
    url: env.FLEETFROG_HUB_URL + mcpPath,
    protocol,
    headers: bearer(env.FLEETFROG_TOKEN),
  });

  const client = yield* McpClient.make({ name: clientName, version: "1" }).pipe(
    Effect.provideService(McpClient.Transport, transport),
  );

  const tools = yield* client.listTools();

  const call = (name: string, args: Schema.JsonObject = {}) => {
    const tool = tools.find((item) => item.name === name);
    assert(tool);

    return client
      .callTool({ tool, arguments: args })
      .pipe(Effect.tap((result) => Effect.sync(() => checkAnswer(tool, result))));
  };

  return { tools, call, callTool: client.callTool, readResource: client.readResource };
}, Effect.provide(NodeHttpClient.layerFetch));

export const reply = (result: McpSchema.CallToolResult) => {
  const [content] = result.content;
  assert(content?.type === "text");

  return Schema.decodeSync(Schema.fromJsonString(Schema.JsonObject))(content.text);
};
