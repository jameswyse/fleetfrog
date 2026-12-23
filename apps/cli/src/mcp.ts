import { Layer, Logger } from "effect";
import { McpProtocol, McpServer } from "effect/ai";

import { clientTools, mcpServer } from "@fleetfrog/client-tools/mcpTools";

import packageJson from "../package.json" with { type: "json" };
import { hubConnection } from "./hubConnection.ts";

export const mcp = McpServer.layerStdio({
  ...mcpServer,
  version: packageJson.version,
  protocols: [McpProtocol.v2025_11_25, McpProtocol.v2025_06_18, McpProtocol.v2025_03_26],
  registrations: clientTools(hubConnection),
}).pipe(Layer.provide(Logger.layer([])), Layer.orDie, Layer.launch);
