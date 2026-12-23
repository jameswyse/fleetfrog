import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

import pdfjs from "pdfjs-dist/package.json" with { type: "json" };

import type { Plugin } from "vite";

const directory = path.dirname(createRequire(import.meta.url).resolve("pdfjs-dist/package.json"));
const served = `assets/pdfjs-${pdfjs.version}/`;

const inFolder = (folder: string) =>
  readdirSync(path.join(directory, folder)).map((name) => `${folder}/${name}`);

const names = [
  "legacy/build/pdf.worker.min.mjs",
  ...inFolder("cmaps"),
  ...inFolder("standard_fonts"),
  ...inFolder("wasm").filter((name) => name.endsWith("_nowasm_fallback.js")),
  "wasm/LICENSE_JBIG2",
  "wasm/LICENSE_OPENJPEG",
  "LICENSE",
];

const read = (name: string) => readFileSync(path.join(directory, name));

export function pdfjsFiles(): Plugin {
  return {
    name: "pdfjs-files",
    generateBundle() {
      for (const name of names) {
        this.emitFile({ type: "asset", fileName: served + name, source: read(name) });
      }
    },
    configureServer(server) {
      server.middlewares.use(`/${served}`, (request, response, next) => {
        const name = names.find((known) => request.url === `/${known}`);

        if (name === undefined) {
          next();

          return;
        }

        response.setHeader(
          "content-type",
          /\.m?js$/u.test(name) ? "text/javascript" : "application/octet-stream",
        );
        response.end(read(name));
      });
    },
  };
}
