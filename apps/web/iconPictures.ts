import { hash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";

import sharp from "sharp";

import { artNames } from "@fleetfrog/protocol/domain/savedIcon";

export const lookup = new URL("../hub/src/icons/pictures.json", import.meta.url);

export async function pictureSource(key: string) {
  const [kind, name] = key.split(":");
  const logo = kind === "logo";
  const svg = await readFile(new URL(`public/icons/${kind}s/${name}.svg`, import.meta.url));

  return { svg, logo };
}

export function fingerprint(svg: Buffer, png: string) {
  return hash("sha256", Buffer.concat([svg, Buffer.from(png, "base64")]));
}

async function generatePictures() {
  const entries = [];

  for (const key of artNames) {
    const { svg, logo } = await pictureSource(key);
    const size = logo ? 46 : 64;
    const background = logo ? "#f5f5f5" : "#00000000";

    const mark = await sharp(svg, { density: 144 })
      .resize(size, size, { fit: "contain", background })
      .png()
      .toBuffer();

    const bytes = await sharp({ create: { width: 64, height: 64, channels: 4, background } })
      .composite([{ input: mark }])
      .png()
      .toBuffer();

    const png = bytes.toString("base64");
    entries.push([key, { png, fingerprint: fingerprint(svg, png) }]);
  }

  await writeFile(lookup, JSON.stringify(Object.fromEntries(entries), null, 2) + "\n");
}

if (import.meta.main) {
  generatePictures().catch((error: unknown) => {
    process.stderr.write(String(error) + "\n");
    process.exitCode = 1;
  });
}
