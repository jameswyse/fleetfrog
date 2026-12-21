import babel from "@rolldown/plugin-babel";
import tailwindcss from "@tailwindcss/vite";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import react, { reactCompilerPreset } from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const effectUi = process.env.FLEETFROG_EFFECT_UI === "1";
const hubUrl = process.env.FLEETFROG_HUB_URL ?? "http://localhost:7420";

export default defineConfig({
  plugins: [
    effectUi
      ? {
          name: "effect-ui-entry",
          transformIndexHtml: {
            order: "pre",
            handler: (html) => html.replace("/src/main.tsx", "/src/effectMain.ts"),
          },
        }
      : [
          tanstackRouter({ target: "react", autoCodeSplitting: true }),
          react(),
          babel({ presets: [reactCompilerPreset()] }),
        ],
    tailwindcss(),
  ],
  server: {
    port: 5173,
    proxy: {
      "/rpc": { target: hubUrl, ws: true },
      "/project-icons": { target: hubUrl },
      "/auth": { target: hubUrl },
      "/avatars": { target: hubUrl },
    },
  },
});
