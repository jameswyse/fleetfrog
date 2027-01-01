import { web } from "@e2e-dev/web";
import { chatgpt } from "e2e/oauth/chatgpt";

import { fleetReportDirectory, registerFleetRunner } from "./tools/e2e/fleetDirectory.ts";

import type { E2EConfig } from "e2e";

const viewport =
  process.env.FLEETFROG_E2E_NARROW === "1"
    ? { width: 390, height: 844 }
    : { width: 1440, height: 1000 };

const url = process.env.FLEETFROG_E2E_URL;

if (url === undefined) {
  throw new Error("Run pnpm test:e2e to start the isolated hub and agent.");
}

const directory = registerFleetRunner();

export default {
  projectId: "fleetfrog-local",
  tests: ["tests/e2e/**/*.e2e.ts"],
  workers: 1,
  retries: 0,
  timeout: 120_000,
  assertionTimeout: 15_000,
  output: fleetReportDirectory(directory),
  cache: { mode: "read-write", dir: ".e2e/cache" },
  trace: "retain-on-failure",
  reporters: ["list", "markdown"],
  agents: {
    default: {
      model: chatgpt("gpt-6.1-sol"),
      maxSteps: 20,
      maxModelCalls: 20,
      context:
        "FleetFrog manages Git checkouts. This isolated test fleet has E2E machine and E2E clone machine. Only act on the repository named in the test, on E2E machine. Use the repository grid to open its checkout panel. Local branches has Switch buttons. More actions for this checkout contains Archive. Archive, in the Grid toolbar on Repos, lists archived checkouts, and each one's Actions menu contains Unarchive. You may view machine settings when asked. Never delete checkouts, empty trash, change machine settings or update the agent.",
    },
  },
  targets: [
    {
      name: "chromium",
      engine: web({ browser: "chromium", viewport }),
      app: {
        url,
        identity: "fleetfrog-local-sandbox",
        permissions: { "clipboard-read": "grant", "clipboard-write": "grant" },
      },
    },
  ],
} satisfies E2EConfig;
