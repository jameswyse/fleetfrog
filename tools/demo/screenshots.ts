import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { Schema } from "effect";
import { chromium } from "playwright";

import { runCommand } from "../e2e/environment.ts";
import { browserFrame, frameMargin } from "./browserFrame.ts";
import { repository, startDemoHub } from "./demoHub.ts";
import { paintPond, socialPreview, socialPreviewSize } from "./socialPreview.ts";

import type { Browser, Page, ViewportSize } from "playwright";

import type { ColorScheme } from "./browserFrame.ts";

const siteViewport = { width: 1920, height: 1136 };
const readmeWidth = 1440;
const pixelRatio = 2;
const host = "fleetfrog.lily-pond.ts.net";

interface Output {
  readonly file: string;
  readonly scale: number;
}

interface Screen {
  readonly path: string;
  readonly ready: string | RegExp;
  readonly link?: string;
  readonly height?: number;
}

interface Screenshot {
  readonly screen: Screen;
  readonly scheme: ColorScheme;
  readonly viewport: ViewportSize;
  readonly outputs: ReadonlyArray<Output>;
}

const allOnline = /^(\d+) of \1 online$/;

const screens = {
  fleet: { path: "/fleet", ready: "Neoverse-N1", height: 680 },
  machine: {
    path: "/fleet",
    link: 'main a[href^="/fleet/"]:has-text("MacBook Pro")',
    ready: "A customer's endpoint was down",
    height: 1170,
  },
  projects: { path: "/projects", ready: "Recipe Box", height: 560 },
  project: {
    path: "/projects",
    link: 'main a[href^="/projects/"]',
    ready: "Update the webhook guide",
  },
  library: { path: "/library", ready: "Checkout release", height: 700 },
  "library-item": {
    path: "/library",
    link: 'main a[href^="/library/"]',
    ready: "How Lilypad sends webhooks",
  },
  usage: { path: "/usage", ready: "Estimated API cost" },
  sessions: { path: "/sessions", ready: "A customer's endpoint was down" },
  session: {
    path: "/sessions",
    link: 'main a[href^="/sessions/"]:has-text("A customer\'s endpoint was down")',
    ready: "tool calls",
  },
  repos: { path: "/repos/grid", ready: allOnline },
  settings: {
    path: "/settings/sessions",
    ready: "MacBook Pro",
    height: 576,
  },
  "audit-log": {
    path: "/settings/audit-log",
    ready: "Reported a problem in the project Lilypad",
    height: 1090,
  },
} satisfies Record<string, Screen>;

function readmeScreenshots([name, screen]: [string, Screen]): ReadonlyArray<Screenshot> {
  return (["light", "dark"] as const).map((scheme) => ({
    screen,
    scheme,
    viewport: { width: readmeWidth, height: screen.height ?? 900 },
    outputs: [{ file: `docs/images/${name}-${scheme}.webp`, scale: 0.5 }],
  }));
}

function siteScreenshot(screen: Screen, name: string): Screenshot {
  return {
    screen,
    scheme: "dark",
    viewport: siteViewport,
    outputs: [
      { file: `apps/site/src/images/${name}.webp`, scale: 0.5 },
      { file: `apps/site/src/images/${name}@2x.webp`, scale: 1 },
    ],
  };
}

const socialScreenshot = siteScreenshot(screens.repos, "screenshot");

const screenshots = [
  ...Object.entries(screens).flatMap(readmeScreenshots),
  siteScreenshot(screens.project, "project"),
  siteScreenshot(screens.session, "session"),
  siteScreenshot(screens.usage, "usage"),
  siteScreenshot(screens["audit-log"], "audit-log"),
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

async function openLibraryProject(browser: Browser, url: string) {
  const page = await browser.newPage();

  try {
    await page.goto(url + screens.library.path);
    await page.getByRole("button", { name: /^Lilypad\s*\d/ }).click();
    await page.waitForFunction(
      () => (localStorage.getItem("fleetfrog.openLibraryProjects") ?? "[]") !== "[]",
    );
  } finally {
    await page.close();
  }
}

async function capture(
  browser: Browser,
  { url, screenshot }: { url: string; screenshot: Screenshot },
) {
  const { screen, scheme, viewport } = screenshot;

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

async function frame(
  browser: Browser,
  { image, screenshot: { scheme, viewport } }: { image: Buffer; screenshot: Screenshot },
) {
  const page = await browser.newPage({
    viewport: { width: viewport.width + frameMargin * 2, height: viewport.height },
    deviceScaleFactor: pixelRatio,
  });

  try {
    await page.setContent(
      browserFrame({
        scheme,
        screenshot: `data:image/png;base64,${image.toString("base64")}`,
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

async function socialCard(browser: Browser, framed: Buffer) {
  const page = await browser.newPage({ viewport: socialPreviewSize, deviceScaleFactor: 1 });

  try {
    await page.setContent(
      socialPreview({
        screenshot: `data:image/png;base64,${framed.toString("base64")}`,
        screenshotWidth: siteViewport.width + frameMargin * 2,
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

    const save = async (screenshot: Screenshot) => {
      const image = await capture(browser, { url: hub.url, screenshot });
      const framed = await frame(browser, { image, screenshot });

      for (const output of screenshot.outputs) {
        const destination = path.join(repository, output.file);

        mkdirSync(path.dirname(destination), { recursive: true });
        writeFileSync(destination, await encodeWebp(encoderPage, framed, output.scale));
        process.stdout.write(`Wrote ${output.file}\n`);
      }

      return framed;
    };

    const social = await socialCard(browser, await save(socialScreenshot));

    writeFileSync(path.join(repository, socialPreviewFile), social);
    process.stdout.write(`Wrote ${socialPreviewFile}\n`);

    await openLibraryProject(browser, hub.url);

    const waiting = screenshots.values();

    await Promise.all(
      Array.from({ length: 4 }, async () => {
        for (const screenshot of waiting) {
          await save(screenshot);
        }
      }),
    );
  } finally {
    await browser.close();
  }
} finally {
  process.removeListener("SIGINT", interrupt);
  await hub.close();
}
