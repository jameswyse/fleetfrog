import { createLintConfig } from "@jameswyse/oxc-config/oxlint";

const testFiles = ["**/*.test.ts"];
const nodeModules = ["node:*", "node:*/**", "@effect/platform-node", "@effect/platform-node/**"];

const migrations = "apps/hub/src/persistence/migrations";

const migrationsThatImportHubCode = [
  "0006_history_tools.ts",
  "0079_libraryVisibleText.ts",
  "0148_t3SenderNotices.ts",
  "0183_libraryTree.plan.ts",
  "0183_libraryTree.ts",
  "0184_libraryCommentApprovals.ts",
].map((name) => `${migrations}/${name}`);

export default createLintConfig({
  root: import.meta.dirname,
  ignorePatterns: ["apps/hub/src/demo/library/**"],
  node: ["apps/hub/**/*.ts", "packages/**/*.ts"],
  tests: ["**/*.e2e.ts"],
  effect: true,
  env: [
    "tools/database/**",
    "tools/e2e/**",
    "tools/demo/**",
    "tools/performance/**",
    "tests/compose/**",
    "apps/hub/src/hubBuild.ts",
  ],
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
    {
      files: [`${migrations}/**`],
      ignore: [
        ...testFiles,
        `${migrations}/testDatabaseUpgrade.ts`,
        ...migrationsThatImportHubCode,
      ],
      deny: [
        "@fleetfrog/**",
        "packages/**",
        "tools/**",
        "tests/**",
        "apps/!(hub)/**",
        "apps/hub/*",
        "apps/hub/!(src)/**",
        "apps/hub/src/*",
        "apps/hub/src/!(persistence)/**",
        "apps/hub/src/persistence/*",
        "apps/hub/src/persistence/!(migrations)/**",
      ],
      message:
        "A migration has to keep doing what it did when it was released, so it can't use code that changes later. Copy what it needs into the migrations folder.",
    },
  ],
  overrides: [
    { files: ["apps/web/src/**/*.ts"], env: { browser: true } },
    {
      files: ["packages/domain/src/**/*.policy.ts"],
      rules: { "wyse/no-generic-file-suffix": "off" },
    },
  ],
});
