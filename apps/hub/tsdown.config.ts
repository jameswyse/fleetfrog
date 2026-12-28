import { defineConfig } from "tsdown";

export default defineConfig({
  entry: ["src/main.ts", "src/command.ts", "src/backups/folderWorker.ts"],
  platform: "node",
  target: "node26",
  format: "esm",
  define: {
    "process.env.FLEETFROG_COMMIT": JSON.stringify(process.env.FLEETFROG_COMMIT ?? ""),
  },
  copy: "src/demo/library",
  deps: { alwaysBundle: [/^@fleetfrog\//] },
});
