import { defineConfig } from "tsdown";

export default defineConfig({
  entry: ["src/main.ts", "src/command.ts", "src/backups/folderWorker.ts"],
  platform: "node",
  target: "node26",
  format: "esm",
  define: {
    "process.env.FLEETFROG_COMMIT": JSON.stringify(process.env.FLEETFROG_COMMIT ?? ""),
    "process.env.FLEETFROG_RELEASE": JSON.stringify(process.env.FLEETFROG_RELEASE ?? ""),
  },
  copy: ["src/demo/library", "src/icons/pictures.bin", "src/icons/pictures.json"],
  deps: { alwaysBundle: [/^@fleetfrog\//] },
});
