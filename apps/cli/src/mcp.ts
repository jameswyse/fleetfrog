import { Cause, Effect, Layer, Logger, Predicate, Schema } from "effect";
import { McpProtocol, McpSchema, McpServer } from "effect/ai";

import packageJson from "../package.json" with { type: "json" };
import { clientFailure } from "./clientFailure.ts";
import { operations } from "./operations.ts";

const tools = operations.map(({ name, newIds, description, schema }) => {
  const readOnlyHint = newIds.length === 0;

  const help = [];

  if (!readOnlyHint) {
    const ids = newIds.join(" and ");

    help.push(`Generate fresh lowercase UUIDs for ${ids}. Reuse the same IDs and input on retry.`);
  }

  if ("target" in schema.fields) {
    help.push("Use a hostname for a Jira site and a slug for a Sentry organization.");
  }

  if (name === "history-session") {
    help.push(
      "Pass from for the next page. For a long event, use its zero-based ordinal as from and a character offset. Length is the full character count.",
    );
  }

  return new McpSchema.Tool({
    name,
    description: [description, ...help].join(" "),
    inputSchema: Schema.decodeUnknownSync(McpSchema.ToolJson)({
      ...Schema.toJsonSchemaDocument(schema).schema,
      additionalProperties: false,
    }),
    annotations: McpSchema.ToolAnnotations.make({
      readOnlyHint,
      destructiveHint: !readOnlyHint && name !== "record",
      idempotentHint: readOnlyHint || name === "record",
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

    const input =
      name === "history-session" && Predicate.isObject(args) ? { offset: 0, ...args } : args;

    const result = yield* Effect.result(operation.run(input));
    const isError = result._tag === "Failure";
    const value = isError ? clientFailure(result.failure) : result.success;

    return new McpSchema.CallToolResult({
      isError,
      content: [McpSchema.TextContent.make({ text: JSON.stringify(value) })],
      ...(!isError && { structuredContent: value }),
    });
  }),
});

export const mcp = McpServer.layerStdio({
  name: "fleetfrog-projects",
  version: packageJson.version,
  protocols: [McpProtocol.v2025_11_25, McpProtocol.v2025_06_18, McpProtocol.v2025_03_26],
  registrations,
}).pipe(Layer.provide(Logger.layer([])), Layer.orDie, Layer.launch);
