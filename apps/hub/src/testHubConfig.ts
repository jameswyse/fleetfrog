import { Layer } from "effect";

import { HubConfig } from "./hubConfig.ts";

export function testHubConfig(overrides: Partial<HubConfig["Service"]> = {}) {
  return Layer.succeed(HubConfig)({
    dataDirectory: "unused",
    libraryDirectory: "unused",
    host: "127.0.0.1",
    dashboardPort: 0,
    agentPort: 7421,
    agentTls: "self-signed",
    agentUrl: null,
    tailscaleSocket: null,
    dashboardSocket: null,
    webRoot: null,
    authModeOverride: null,
    projects: "memory",
    demo: false,
    ...overrides,
  });
}
