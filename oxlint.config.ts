import { createLintConfig } from "@jameswyse/oxc-config/oxlint";

const testFiles = ["**/*.test.ts"];
const nodeModules = ["node:*", "node:*/**", "@effect/platform-node", "@effect/platform-node/**"];

export default createLintConfig({
  root: import.meta.dirname,
  ignorePatterns: ["apps/hub/src/demo/library/**"],
  react: ["apps/site/src/**/*.ts"],
  node: ["apps/hub/**/*.ts", "packages/**/*.ts"],
  tests: ["**/*.e2e.ts"],
  effect: true,
  env: ["tools/database/**", "tools/e2e/**", "tools/demo/**", "tools/performance/**"],
  boundaries: [
    {
      files: ["packages/protocol/src/**"],
      ignore: testFiles,
      deny: nodeModules,
      message: "The dashboard runs the protocol in the browser, so it can't import Node modules.",
    },
    {
      files: ["apps/web/src/**", "apps/site/src/**"],
      ignore: testFiles,
      deny: nodeModules,
      message: "This code runs in the browser, so it can't import Node modules.",
    },
    {
      files: ["apps/web/src/**"],
      deny: ["@fleetfrog/protocol/agent/**", "packages/protocol/src/agent/**"],
      message: "The dashboard talks to the hub through @fleetfrog/protocol/dashboard.",
    },
    {
      files: ["packages/protocol/src/domain/**"],
      ignore: testFiles,
      deny: ["packages/protocol/src/{agent,dashboard,pairing}/**"],
      message: "The domain types are the base the agent, dashboard and pairing protocols build on.",
    },
    {
      files: ["packages/protocol/src/agent/**"],
      ignore: testFiles,
      deny: ["packages/protocol/src/dashboard/**"],
      message: "The agent protocol is between the hub and agents, apart from the dashboard's.",
    },
    {
      files: ["packages/protocol/src/dashboard/**"],
      ignore: testFiles,
      deny: ["packages/protocol/src/agent/**"],
      message: "The dashboard protocol is between the hub and the browser, apart from the agents'.",
    },
  ],
  overrides: [
    { files: ["apps/web/src/**/*.ts"], env: { browser: true } },
    {
      files: ["packages/domain/src/**/*.policy.ts"],
      rules: { "wyse/no-generic-file-suffix": "off" },
    },
    {
      files: ["apps/hub/src/projects/projectRunner.ts", "apps/hub/src/projects/alchemy.run.ts"],
      rules: { "import/no-default-export": "off" },
    },
  ],
});
