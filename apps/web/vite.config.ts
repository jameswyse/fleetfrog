import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";

import { pdfjsFiles } from "./pdfjsFiles.ts";

const hubUrl = process.env.FLEETFROG_HUB_URL ?? "http://localhost:7420";

export default defineConfig({
  plugins: [tailwindcss(), pdfjsFiles()],
  server: {
    port: 5173,
    proxy: {
      "/rpc": { target: hubUrl, ws: true },
      "/client": { target: hubUrl },
      "/mcp": { target: hubUrl },
      "/.well-known": { target: hubUrl },
      "/oauth/register": { target: hubUrl },
      "/oauth/token": { target: hubUrl },
      "/oauth/revoke": { target: hubUrl },
      "/auth": { target: hubUrl },
      "/avatars": { target: hubUrl },
      "/machine-icons": { target: hubUrl },
      "/library-files": { target: hubUrl },
      "/library-previews": { target: hubUrl },
      "/library-uploads": { target: hubUrl },
    },
  },
});
