import { gzipSync } from "node:zlib";

import type { Plugin } from "vite";

const maxBytes = 460_000;

export function dashboardSize(): Plugin {
  return {
    name: "dashboard-size",
    apply: "build",
    generateBundle: {
      order: "post",
      handler(_, bundle) {
        const entry = Object.values(bundle).find(
          (file) => file.type === "chunk" && file.isEntry && file.name === "index",
        );

        if (!entry) {
          this.error("Cannot measure the dashboard without its entry script.");
        }

        const scripts = new Set([entry.fileName]);
        let bytes = 0;

        for (const name of scripts) {
          const script = bundle[name];

          if (script?.type !== "chunk") {
            this.error(`Cannot measure dashboard script ${name}.`);
          }

          bytes += gzipSync(script.code).length;

          for (const dependency of script.imports) {
            scripts.add(dependency);
          }
        }

        if (bytes > maxBytes) {
          this.error(
            `The dashboard loads ${bytes} bytes of gzipped JavaScript before opening a page. Keep it under ${maxBytes} bytes by loading page code on demand.`,
          );
        }
      },
    },
  };
}
