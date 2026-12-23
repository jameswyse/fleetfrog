import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { Schema } from "effect";
import { chromium } from "playwright";

import { demoMachines } from "../../apps/hub/src/demo/demoFleetData.ts";
import { runCommand } from "../e2e/environment.ts";
import { browserFrame, frameMargin } from "./browserFrame.ts";
import { repository, startDemoHub } from "./demoHub.ts";
import { paintPond, socialPreview, socialPreviewSize } from "./socialPreview.ts";

import type { Browser, Page } from "playwright";

import type { ColorScheme } from "./browserFrame.ts";

const viewport = { width: 1920, height: 1136 };
const pixelRatio = 2;
const host = "fleetfrog.lily-pond.ts.net";

interface Output {
  readonly scheme: ColorScheme;
  readonly file: string;
  readonly scale: number;
}

interface Screen {
  readonly path: string;
  readonly ready: string;
  readonly link?: string;
  readonly outputs: ReadonlyArray<Output>;
}

const readmeOutputs = (name: string): ReadonlyArray<Output> => [
  { scheme: "light", file: `docs/images/${name}-light.webp`, scale: 0.5 },
  { scheme: "dark", file: `docs/images/${name}-dark.webp`, scale: 0.5 },
];

const siteOutputs = (name: string): ReadonlyArray<Output> => [
  { scheme: "dark", file: `apps/site/src/images/${name}.webp`, scale: 0.5 },
  { scheme: "dark", file: `apps/site/src/images/${name}@2x.webp`, scale: 1 },
];

const repos: Screen = {
  path: "/repos",
  ready: `${demoMachines.length} of ${demoMachines.length} online`,
  outputs: [...readmeOutputs("repos"), ...siteOutputs("screenshot")],
};

const otherScreens: ReadonlyArray<Screen> = [
  {
    path: "/projects",
    link: 'main a[href^="/projects/"]',
    ready: "Claude Code on MacBook Pro",
    outputs: [...readmeOutputs("project"), ...siteOutputs("project")],
  },
  {
    path: "/sessions",
    link: 'main a[href^="/sessions/"]:has-text("A customer\'s endpoint was down")',
    ready: "tool calls",
    outputs: [...readmeOutputs("session"), ...siteOutputs("session")],
  },
  {
    path: "/usage",
    ready: "Estimated cost",
    outputs: [...readmeOutputs("usage"), ...siteOutputs("usage")],
  },
];

const socialPreviewFile = "apps/site/public/og.png";

function fontFace(family: string, file: string, style: "normal" | "italic" = "normal") {
  const data = readFileSync(path.join(repository, file)).toString("base64");

  return `@font-face { font-family: "${family}"; font-style: ${style}; font-weight: 100 900; font-display: block; src: url(data:font/woff2;base64,${data}) format("woff2"); }`;
}

function dataUrl(mediaType: string, file: string) {
  return `data:${mediaType};base64,${readFileSync(path.join(repository, file)).toString("base64")}`;
}

const fonts = [
  fontFace(
    "Inter Variable",
    "node_modules/@fontsource-variable/inter/files/inter-latin-wght-normal.woff2",
  ),
  fontFace(
    "JetBrains Mono Variable",
    "node_modules/@fontsource-variable/jetbrains-mono/files/jetbrains-mono-latin-wght-normal.woff2",
  ),
].join("\n");

const siteFonts = [
  fontFace(
    "Fraunces Variable",
    "apps/site/node_modules/@fontsource-variable/fraunces/files/fraunces-latin-soft-normal.woff2",
  ),
  fontFace(
    "Fraunces Variable",
    "apps/site/node_modules/@fontsource-variable/fraunces/files/fraunces-latin-soft-italic.woff2",
    "italic",
  ),
].join("\n");

const pinnedFonts = `${fonts}
html { font-family: "Inter Variable", sans-serif !important; }
:root { --font-mono: "JetBrains Mono Variable", monospace !important; }`;

const favicon = dataUrl("image/svg+xml", "apps/web/public/favicon.svg");

const decodeBase64 = Schema.decodeUnknownSync(Schema.String);

const settled =
  "Promise.all([document.fonts.ready, ...Array.from(document.images, (image) => image.decode())])";

const quiet = `new Promise((resolve) => {
  let timer;
  const finish = () => {
    observer.disconnect();
    resolve(true);
  };
  const observer = new MutationObserver(() => {
    clearTimeout(timer);
    timer = setTimeout(finish, 750);
  });
  observer.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true });
  timer = setTimeout(finish, 750);
})`;

const encoder = `<script>
  async function encodeWebp(source, factor) {
    const image = new Image();

    image.src = source;
    await image.decode();

    const canvas = document.createElement("canvas");

    canvas.width = Math.round(image.naturalWidth * factor);
    canvas.height = Math.round(image.naturalHeight * factor);

    const context = canvas.getContext("2d");

    context.imageSmoothingQuality = "high";
    context.drawImage(image, 0, 0, canvas.width, canvas.height);

    return canvas.toDataURL("image/webp", 0.92).split(",")[1];
  }
</script>`;

async function capture(
  browser: Browser,
  { url, screen, scheme }: { url: string; screen: Screen; scheme: ColorScheme },
) {
  const context = await browser.newContext({
    viewport,
    deviceScaleFactor: pixelRatio,
    colorScheme: scheme,
    reducedMotion: "reduce",
    bypassCSP: true,
  });

  try {
    const page = await context.newPage();

    await page.goto(url + screen.path);
    await page.addStyleTag({ content: pinnedFonts });

    if (screen.link !== undefined) {
      await page.locator(screen.link).first().click();
    }

    await page.getByText(screen.ready).first().waitFor({ timeout: 30_000 });
    await page.evaluate(quiet);
    await page.evaluate(settled);

    return await page.screenshot({ animations: "disabled", caret: "hide" });
  } finally {
    await context.close();
  }
}

async function frame(browser: Browser, screenshot: Buffer, scheme: ColorScheme) {
  const page = await browser.newPage({
    viewport: { width: viewport.width + frameMargin * 2, height: viewport.height },
    deviceScaleFactor: pixelRatio,
  });

  try {
    await page.setContent(
      browserFrame({
        scheme,
        screenshot: `data:image/png;base64,${screenshot.toString("base64")}`,
        width: viewport.width,
        height: viewport.height,
        host,
        title: "FleetFrog",
        favicon,
        fonts,
      }),
    );
    await page.evaluate(settled);

    return await page.screenshot({ fullPage: true, omitBackground: true });
  } finally {
    await page.close();
  }
}

async function framedCapture(browser: Browser, options: Parameters<typeof capture>[1]) {
  return frame(browser, await capture(browser, options), options.scheme);
}

async function socialCard(browser: Browser, framed: Buffer) {
  const page = await browser.newPage({ viewport: socialPreviewSize, deviceScaleFactor: 1 });

  try {
    await page.setContent(
      socialPreview({
        screenshot: `data:image/png;base64,${framed.toString("base64")}`,
        screenshotWidth: viewport.width + frameMargin * 2,
        frog: dataUrl("image/svg+xml", "apps/site/public/favicon.svg"),
        fonts: siteFonts,
      }),
    );
    await page.evaluate(settled);
    await page.evaluate(paintPond);

    return await page.screenshot();
  } finally {
    await page.close();
  }
}

async function encodeWebp(encoderPage: Page, png: Buffer, scale: number) {
  const source = JSON.stringify(`data:image/png;base64,${png.toString("base64")}`);
  const encoded = decodeBase64(await encoderPage.evaluate(`encodeWebp(${source}, ${scale})`));

  return Buffer.from(encoded, "base64");
}

const pnpmPath = process.env.npm_execpath;

if (pnpmPath === undefined) {
  throw new Error("Run this command through pnpm screenshots.");
}

const controller = new AbortController();
const interrupt = () => controller.abort("SIGINT");

process.once("SIGINT", interrupt);

await runCommand(pnpmPath, ["build", "--filter=@fleetfrog/web"], process.env, controller.signal);

const hub = await startDemoHub({ signal: controller.signal });

try {
  const browser = await chromium.launch({ args: ["--font-render-hinting=none"] });

  try {
    const encoderPage = await browser.newPage();

    await encoderPage.setContent(encoder);

    const save = async (screen: Screen) => {
      const [light, dark] = await Promise.all([
        framedCapture(browser, { url: hub.url, screen, scheme: "light" }),
        framedCapture(browser, { url: hub.url, screen, scheme: "dark" }),
      ]);

      for (const output of screen.outputs) {
        const destination = path.join(repository, output.file);
        const framed = output.scheme === "light" ? light : dark;

        mkdirSync(path.dirname(destination), { recursive: true });
        writeFileSync(destination, await encodeWebp(encoderPage, framed, output.scale));
        process.stdout.write(`Wrote ${output.file}\n`);
      }

      return dark;
    };

    const reposInDark = await save(repos);

    for (const screen of otherScreens) {
      await save(screen);
    }

    writeFileSync(path.join(repository, socialPreviewFile), await socialCard(browser, reposInDark));
    process.stdout.write(`Wrote ${socialPreviewFile}\n`);
  } finally {
    await browser.close();
  }
} finally {
  process.removeListener("SIGINT", interrupt);
  await hub.close();
}
