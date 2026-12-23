import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { publishedComposeFile } from "./installation.ts";

const changes = [
  ["image: postgres:18", "image: postgres:17"],
  ["- postgres:/var/lib/postgresql\n", "- postgres:/var/lib/postgresql/data\n"],
] as const;

export function composeFileWithPostgres17(directory: string) {
  let text = readFileSync(publishedComposeFile, "utf8");

  for (const [current, earlier] of changes) {
    assert(text.includes(current), `compose.yaml no longer has ${current}`);
    text = text.replace(current, earlier);
  }

  const file = path.join(directory, "postgres17.yaml");
  writeFileSync(file, text);

  return file;
}
