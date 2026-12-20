import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Cause, Effect, Layer, Schema } from "effect";
import { McpProtocol, McpSchema, McpServer } from "effect/ai";

import packageJson from "../../package.json" with { type: "json" };
import { operations } from "./cli.ts";

const tools = operations.map(({ name, description, schema }) => {
  const readOnlyHint = name === "list" || name === "read";

  return new McpSchema.Tool({
    name,
    description,
    inputSchema: Schema.decodeUnknownSync(McpSchema.ToolJson)({
      ...Schema.toJsonSchemaDocument(schema).schema,
      additionalProperties: false,
    }),
    annotations: McpSchema.ToolAnnotations.make({
      readOnlyHint,
      destructiveHint: !readOnlyHint,
      idempotentHint: readOnlyHint,
      openWorldHint: false,
    }),
  });
});

const registrations = McpServer.toolSource({
  list: Effect.succeed(tools),
  call: Effect.fnUntraced(function* (name: string, args: unknown) {
    const operation = operations.find((tool) => tool.name === name);

    if (!operation) {
      return yield* new Cause.NoSuchElementError();
    }

    const result = yield* Effect.result(operation.run(args));
    const isError = result._tag === "Failure";
    const value = isError ? result.failure : result.success;

    return new McpSchema.CallToolResult({
      isError,
      content: [McpSchema.TextContent.make({ text: JSON.stringify(value) })],
      ...(!isError && { structuredContent: value }),
    });
  }),
});

McpServer.layerStdio({
  name: "fleetfrog-projects",
  version: packageJson.version,
  protocols: [McpProtocol.v2025_11_25, McpProtocol.v2025_06_18, McpProtocol.v2025_03_26],
  registrations,
}).pipe(
  Layer.provide(NodeServices.layer),
  Layer.launch,
  NodeRuntime.runMain({ disableErrorReporting: true }),
);
