import { readFileSync } from "node:fs";

import { defineConfig } from "tsdown";

export default defineConfig({
  entry: { "fleetfrog-cli": "src/main.ts" },
  inputOptions: { resolve: { conditionNames: ["fleetfrog-cli"] } },
  platform: "node",
  target: "node26",
  format: "esm",
  footer: ["../../LICENSE", "node_modules/effect/LICENSE"]
    .map((path) => JSON.stringify(readFileSync(path, "utf8")))
    .join(";\n"),
  deps: {
    onlyImport: [],
    onlyBundle: ["effect", "@effect/platform-node", "@effect/platform-node-shared"],
  },
});
