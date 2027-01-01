import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";

import { chatPath } from "@fleetfrog/protocol/library/shownItem";

import { dashboardSize } from "./dashboardSize.ts";
import { pdfjsFiles } from "./pdfjsFiles.ts";

const hubUrl = process.env.FLEETFROG_HUB_URL ?? "http://localhost:7420";

export default defineConfig({
  plugins: [tailwindcss(), pdfjsFiles(), dashboardSize()],
  build: {
    rolldownOptions: {
      input: { index: "index.html", chat: "src/chatMain.ts" },
      output: {
        codeSplitting: {
          inlineChunks: { maxSize: 60_000 },
        },
        entryFileNames: ({ name }) =>
          name === "chat" ? `${chatPath.slice(1)}/start.js` : "assets/[name]-[hash].js",
      },
    },
  },
  worker: { format: "es" },
  experimental: {
    renderBuiltUrl: (_, { hostType }) => (hostType === "js" ? { relative: true } : undefined),
  },
  server: {
    port: 5173,
    proxy: {
      "/rpc": { target: hubUrl, ws: true },
      "/service-worker.js": { target: hubUrl },
      "/mobile/v1": { target: hubUrl },
      "/client": { target: hubUrl },
      "/pair/browser": { target: hubUrl },
      "/mcp": { target: hubUrl },
      "/.well-known": { target: hubUrl },
      "/oauth/register": { target: hubUrl },
      "/oauth/token": { target: hubUrl },
      "/oauth/revoke": { target: hubUrl },
      "/auth": { target: hubUrl },
      "/avatars": { target: hubUrl },
      "/machine-icons": { target: hubUrl },
      "/library-files": { target: hubUrl },
      "/library-pages": { target: hubUrl },
      "/library-previews": { target: hubUrl },
      "/library-icons": { target: hubUrl },
      "/library-uploads": { target: hubUrl },
    },
  },
});
