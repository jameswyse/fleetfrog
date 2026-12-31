import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import sharp from "sharp";

import { agentNames } from "./src/ui/agentNames.ts";
import { iconNames, namedIcon } from "./src/ui/iconLibrary.ts";

async function bundleDashboard(output: string | undefined) {
  if (!output) {
    throw new Error("Supply the mobile app's resources directory.");
  }

  const symbols = new Map<string, string>();

  for (const name of iconNames) {
    const icon = namedIcon(name);

    if (!icon) {
      throw new Error(`Unknown dashboard icon ${name}`);
    }

    const elements = icon.map(([tag, attributes]) => {
      const attrs = Object.entries(attributes).map(([key, value]) => `${key}="${value}"`);

      return `<${tag} ${attrs.join(" ")}/>`;
    });

    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96" viewBox="0 0 24 24" fill="none" stroke="black" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${elements.join("")}</svg>`;
    const png = await sharp(Buffer.from(svg)).png().toBuffer();
    symbols.set(name, png.toString("base64"));
  }

  await mkdir(output, { recursive: true });
  await writeFile(join(output, "agent-names.json"), JSON.stringify(agentNames));
  await writeFile(join(output, "project-icons.json"), JSON.stringify(Object.fromEntries(symbols)));
}

if (import.meta.main) {
  bundleDashboard(process.argv[2]).catch((error: unknown) => {
    process.stderr.write(String(error) + "\n");
    process.exitCode = 1;
  });
}
