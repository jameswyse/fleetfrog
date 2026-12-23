import { defineConfig } from "tsdown";

export default defineConfig({
  entry: ["src/main.ts", "src/command.ts"],
  platform: "node",
  target: "node26",
  format: "esm",
  copy: "src/demo/library",
  deps: { alwaysBundle: [/^@fleetfrog\//] },
});
