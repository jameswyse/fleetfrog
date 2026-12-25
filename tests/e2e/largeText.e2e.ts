import { test } from "@e2e-dev/web";
import { expect } from "e2e";

import { startDemoHub } from "../../tools/demo/demoHub.ts";

const screenWidths = [320, 390, 768, 1280];

test("[deterministic] every page and menu fits the screen with text at 200%", async ({
  browser,
  screen,
}) => {
  const hub = await startDemoHub({ signal: AbortSignal.timeout(110_000) });

  const enlargeText = () => browser.evaluate(`document.documentElement.style.fontSize = "200%"`);

  const sidewaysScroll = () =>
    browser.evaluate<number>("document.documentElement.scrollWidth - innerWidth");

  const controlsOffScreen = () =>
    browser.evaluate<ReadonlyArray<string>>(`(() => {
      const menu = document.activeElement.closest("[role='dialog']");

      return [...menu.querySelectorAll("button, select, label")]
        .filter((control) => {
          const { left, right } = control.getBoundingClientRect();

          return left < 0 || right > innerWidth;
        })
        .map((control) => control.textContent || control.getAttribute("aria-label"));
    })()`);

  const addressOf = async (list: string, name: string | RegExp) => {
    await browser.goto(`${hub.url}${list}`);
    const link = screen.getByRole("main").getByRole("link", { name }).first();
    await expect(link).toBeVisible();

    return new URL((await link.getAttribute("href")) ?? "", hub.url).href;
  };

  try {
    await browser.setViewport({ width: 1280, height: 844 });
    const machine = await addressOf("/fleet", "MacBook Pro");
    const project = await addressOf("/projects", "Lilypad");
    const session = await addressOf("/sessions", /^A customer's endpoint was down/);

    const pages = [
      { address: `${hub.url}/fleet`, shows: "Fleet" },
      { address: machine, shows: "MacBook Pro" },
      { address: `${hub.url}/projects`, shows: "Projects" },
      { address: project, shows: "Lilypad" },
      { address: `${hub.url}/repos`, shows: "Repos" },
      { address: `${hub.url}/library`, shows: "Library" },
      { address: session, shows: /^A customer's endpoint was down/ },
      { address: `${session}?view=timeline`, shows: /^A customer's endpoint was down/ },
      { address: `${hub.url}/settings/backups`, shows: "Backups" },
    ];

    for (const { address, shows } of pages) {
      await browser.goto(address);
      await expect(screen.getByRole("heading", { name: shows }).first()).toBeVisible();
      await enlargeText();

      for (const width of screenWidths) {
        await browser.setViewport({ width, height: 844 });
        await expect.poll(sidewaysScroll).toBe(0);
      }
    }

    await browser.setViewport({ width: 320, height: 844 });

    for (const list of ["fleet", "projects", "library"]) {
      await browser.goto(`${hub.url}/${list}`);
      await enlargeText();

      for (const name of [/^Filter/, "View options"]) {
        await screen.getByRole("button", { name }).click();
        await expect(screen.getByRole("dialog")).toBeVisible();
        await expect.poll(controlsOffScreen).toEqual([]);
        await browser.keyboard.press("Escape");
        await expect(screen.getByRole("dialog")).toBeHidden();
      }
    }
  } finally {
    await hub.close();
  }
});

test("[deterministic] a repo's panel takes focus when large text makes it cover the page", async ({
  app,
  browser,
  screen,
}) => {
  await browser.setViewport({ width: 1280, height: 844 });
  await app.open("/repos");
  const repo = screen.getByRole("rowheader").getByRole("button", { name: /^dirty-project/ });
  await expect(repo).toBeVisible();
  await browser.evaluate(`document.documentElement.style.fontSize = "200%"`);
  await repo.click();
  await expect(screen.getByRole("heading", { name: "dirty-project" })).toBeFocused();
});
