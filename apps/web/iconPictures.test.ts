import { readFile, readdir } from "node:fs/promises";

import { Schema } from "effect";
import { assert, test } from "ubqtest";

import { devices } from "@fleetfrog/protocol/domain/iconCatalogue";
import { logos, searchLogos } from "@fleetfrog/protocol/domain/logoSearch";
import { SavedIcon } from "@fleetfrog/protocol/domain/savedIcon";

import { artNames, fingerprint, lookup, pack, pictureSource } from "./iconPictures.ts";
import { sharedLogos } from "./sharedLogos.ts";

const tags = new Set(
  "svg g defs path circle rect ellipse linearGradient radialGradient stop clipPath mask".split(" "),
);

const attributes = new Set(
  "viewBox fill d cx cy r id clipPathUnits clip-path transform fill-opacity fill-rule stroke opacity x1 x2 y1 y2 gradientUnits offset stop-color width height rx stroke-linejoin stroke-width stroke-linecap x y transform-origin clip-rule preserveAspectRatio color maskUnits mask stroke-miterlimit gradientTransform stop-opacity stroke-opacity mask-type ry paint-order spreadMethod stroke-dasharray fx fy display shape-rendering overflow color-rendering vector-effect stroke-dashoffset visibility aria-labelledby color-interpolation".split(
    " ",
  ),
);

function safeVector(svg: string) {
  if (!svg.startsWith("<svg ") || !svg.endsWith("</svg>") || !svg.includes("viewBox=")) {
    return false;
  }

  const rest = svg.replace(
    /<\/?(\w+)([^<>]*?)\/?>/gu,
    (element: string, tag: string, props: string) => {
      if (!tags.has(tag)) {
        return element;
      }

      return props.replace(
        /\s+([\w-]+)="([^"]*)"/gu,
        (attr: string, name: string, value: string) => {
          if (name === "xmlns" && value === "http://www.w3.org/2000/svg") {
            return "";
          }

          if (!attributes.has(name)) {
            return attr;
          }

          const local = /^url\(#([\w-]+)\)$/u.exec(value);

          if (local) {
            return svg.includes(` id="${local[1]}"`) ? "" : attr;
          }

          return /^[\w #+.,%()-]*$/u.test(value) && !/url\s*\(/iu.test(value) ? "" : attr;
        },
      );
    },
  );

  return !rest.trim();
}

test("only self-contained SVG drawings can enter the logo library", async () => {
  const files = await readdir(new URL("public/icons/logos/", import.meta.url));
  assert.deepEqual(
    files.toSorted(),
    ["LICENSE", "NOTICE", ...logos.map(({ name }) => name + ".svg")].toSorted(),
  );

  for (const { name, label, category } of logos) {
    assert(label && category);
    assert(Schema.is(SavedIcon)("logo:" + name));
    assert(
      safeVector(
        pictureSource("logo:" + name)
          .toString()
          .trim(),
      ),
      name,
    );
  }
});

test("the logo check rejects active content, links and embedded images", () => {
  for (const element of [
    '<image href="data:image/png;base64,AAAA"/>',
    "<script/>",
    '<path onclick="alert(1)"/>',
    '<use href="https://example.com"/>',
    '<path style="fill:red"/>',
    '<path fill="url(https://example.com)"/>',
    '<path fill="url(#missing)"/>',
  ]) {
    assert(!safeVector(`<svg viewBox="0 0 24 24">${element}</svg>`));
  }
});

test("the picker uses FleetFrog's provider, integration and repository drawings", async () => {
  for (const [name, svg] of await sharedLogos()) {
    assert.equal(pictureSource("logo:" + name).toString(), svg, name);
  }
});

test("the committed phone and T3 pictures match the icon catalogue and artwork", async () => {
  const pictures = Schema.decodeSync(
    Schema.fromJsonString(
      Schema.Record(Schema.String, Schema.Tuple([Schema.Int, Schema.String, Schema.String])),
    ),
  )(await readFile(lookup, "utf8"));

  const bytes = await readFile(pack);
  assert.deepEqual(Object.keys(pictures), artNames);
  let offset = 0;

  for (const name of artNames) {
    const entry = pictures[name];
    assert(entry);
    const [length, digest, source] = entry;
    const png = bytes.subarray(offset, offset + length);
    offset += length;
    assert(Schema.is(SavedIcon)("data:image/png;base64," + png.toString("base64")), name);
    assert.equal(fingerprint(png), digest, name);
    assert.equal(
      fingerprint(pictureSource(name)),
      source,
      "Run pnpm --dir apps/web exec node iconPictures.ts to refresh " + name,
    );
  }

  assert.equal(offset, bytes.length);
});

test("search recognises aliases, categories and brand punctuation", () => {
  assert.deepEqual(searchLogos("…"), []);
  assert.deepEqual(searchLogos("日本"), []);

  for (const [query, name] of Object.entries({
    nut: "network-ups-tools",
    k8s: "kubernetes",
    osx: "macos",
    postgres: "postgresql",
    "node.js": "nodejs",
    "vs code": "vscode",
    mcp: "modelcontextprotocol",
    antigravity: "gemini",
  })) {
    assert.equal(searchLogos(query)[0]?.name, name);
  }

  assert(searchLogos("mac").some(({ name }) => name === "macos"));
  assert(searchLogos("databases").some(({ name }) => name === "postgresql"));
});

test("the phone apps have a picture of every device the dashboard can choose", async () => {
  const art = new URL("../mobile/art/drawable-nodpi/", import.meta.url);
  const pictures = (await readdir(art)).filter((name) => name.startsWith("device_"));
  const wanted = Object.keys(devices).map((name) => `device_${name.replaceAll("-", "_")}.png`);
  assert.deepEqual(pictures.toSorted(), wanted.toSorted());
});
