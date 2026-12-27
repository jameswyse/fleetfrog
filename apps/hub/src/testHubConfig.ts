import { tmpdir } from "node:os";
import path from "node:path";

import { Layer } from "effect";

import { HubConfig } from "./hubConfig.ts";

export function testHubConfig(overrides: Partial<HubConfig["Service"]> = {}) {
  return Layer.succeed(HubConfig)({
    dataDirectory: path.join(tmpdir(), "fleetfrog-hub-tests"),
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
    allowedHosts: null,
    trustedProxies: null,
    checkForReleases: false,
    projects: "memory",
    demo: false,
    ...overrides,
  });
}
