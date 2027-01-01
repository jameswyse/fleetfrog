import { Effect, Schema, Struct } from "effect";
import { Html, HtmlServer } from "effect/ui/html";

import { BrandIcon } from "./src/ui/BrandIcon.ts";
import { logoPaths } from "./src/ui/gitHost.ts";
import { Icon } from "./src/ui/Icon.ts";
import { integrationIcons } from "./src/ui/integrationIcons.ts";
import { FrogMark } from "./src/ui/Logo.ts";

import type { Brand } from "./src/ui/brands.ts";

const providers = {
  anthropic: ["claude-code", "#c85a35"],
  openai: ["codex", "#049373"],
  deepseek: ["deepseek", "#4d6bfe"],
  xai: ["grok", "#111111"],
  pi: ["pi", "#ad7c17"],
  opencode: ["opencode", "#212121"],
  kimi: ["kimi", "#0a4f8f"],
  google: ["gemini", "#6a3fc4"],
  zai: ["zai", "#a42763"],
} satisfies Record<Brand, [string, string]>;

const integrations = {
  github: ["github", "#181717"],
  boat: ["boat", "#235beb"],
  exeDev: ["exe-dev", "#151515"],
  fly: ["fly", "#7b3be2"],
  tailscale: ["tailscale", "#242424"],
} satisfies Record<keyof typeof integrationIcons, [string, string]>;

const hosts = {
  bitbucket: "#0052cc",
  codeberg: "#2185d0",
  git: "#f05032",
  gitea: "#54863c",
  github: "#181717",
  gitlab: "#e24329",
  sourcehut: "#111111",
} satisfies Record<keyof typeof logoPaths, string>;

async function render(
  view: (h: Html.H<never>) => ReturnType<typeof FrogMark<never>>,
  color: string,
) {
  const Artwork = Html.component({
    name: "Artwork",
    model: Schema.Null,
    message: Schema.Never,
  }).make({
    init: () => null,
    update: () => null,
    view,
  });

  const { html } = await Effect.runPromise(HtmlServer.renderToHtml(Artwork, {}));
  const svg = /<svg [\s\S]*?<\/svg>/u.exec(html)?.[0];

  if (!svg) {
    throw new Error("Missing SVG artwork");
  }

  return svg
    .replace("<svg ", '<svg xmlns="http://www.w3.org/2000/svg" ')
    .replace(/ (?:class|aria-hidden|role|aria-label|width|height)="[^"]*"/gu, "")
    .replaceAll("currentColor", color);
}

export async function sharedLogos() {
  const pictures = new Map<string, string>();
  pictures.set("fleetfrog", await render((h) => FrogMark(h), "#073e30"));

  for (const name of Struct.keys(providers)) {
    const [key, color] = providers[name];
    pictures.set(key, await render((h) => BrandIcon(h, name), color));
  }

  for (const name of Struct.keys(integrations)) {
    const [key, color] = integrations[name];
    pictures.set(key, await render((h) => Icon(h, integrationIcons[name]), color));
  }

  for (const name of Struct.keys(hosts)) {
    if (!pictures.has(name)) {
      pictures.set(
        name,
        await render(
          (h) =>
            h.svg
              .attrs({ viewBox: "0 0 24 24", fill: hosts[name] })
              .children(h.path.attr("d", logoPaths[name])),
          hosts[name],
        ),
      );
    }
  }

  return pictures;
}
