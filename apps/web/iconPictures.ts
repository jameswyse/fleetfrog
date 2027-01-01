import { hash } from "node:crypto";
import { readFileSync } from "node:fs";
import { writeFile } from "node:fs/promises";

import sharp from "sharp";

import { devices } from "@fleetfrog/protocol/domain/iconCatalogue";
import { logos } from "@fleetfrog/protocol/domain/logoSearch";

import { sharedLogos } from "./sharedLogos.ts";

export const lookup = new URL("../hub/src/icons/pictures.json", import.meta.url);
export const pack = new URL("pictures.bin", lookup);

export const artNames = [
  ...Object.keys(devices).map((name) => "device:" + name),
  ...logos.map(({ name }) => "logo:" + name),
].toSorted();

export function pictureSource(key: string) {
  const [kind, name] = key.split(":");

  return readFileSync(new URL(`public/icons/${kind}s/${name}.svg`, import.meta.url));
}

export function fingerprint(data: Buffer) {
  return hash("sha256", data, "base64");
}

async function generatePictures() {
  for (const [key, svg] of await sharedLogos()) {
    await writeFile(new URL(`public/icons/logos/${key}.svg`, import.meta.url), svg);
  }

  const entries = [];
  const pictures = [];

  for (const key of artNames) {
    const svg = pictureSource(key);
    const logo = key.startsWith("logo:");
    const size = logo ? 46 : 64;
    const background = logo ? "#f5f5f5" : "#00000000";

    const mark = await sharp(svg, { density: 96 })
      .resize(size, size, { fit: "contain", background })
      .png()
      .toBuffer();

    const bytes = await sharp({ create: { width: 64, height: 64, channels: 4, background } })
      .composite([{ input: mark }])
      .png()
      .toBuffer();

    pictures.push(bytes);
    entries.push([key, [bytes.length, fingerprint(bytes), fingerprint(svg)]]);
  }

  await writeFile(pack, Buffer.concat(pictures));
  await writeFile(lookup, JSON.stringify(Object.fromEntries(entries), null, 2) + "\n");
}

if (import.meta.main) {
  generatePictures().catch((error: unknown) => {
    process.stderr.write(String(error) + "\n");
    process.exitCode = 1;
  });
}
