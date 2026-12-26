import { test } from "@e2e-dev/web";
import { expect } from "e2e";

import { startDemoHub } from "../../tools/demo/demoHub.ts";
import { openPage } from "./testFleet.ts";

test("[deterministic] Limits opens from the menu and fits a small screen with large text", async ({
  browser,
  screen,
}) => {
  const hub = await startDemoHub({ signal: AbortSignal.timeout(110_000) });

  const sidewaysScroll = () =>
    browser.evaluate<number>("document.documentElement.scrollWidth - innerWidth");

  try {
    await browser.goto(`${hub.url}/usage?range=week`);
    await openPage(screen, "Limits");
    await expect(browser).toHaveURL(/\/limits$/);
    await expect(screen.getByRole("heading", { name: "Limits", exact: true })).toBeFocused();
    await expect(screen.getByRole("heading", { name: "Claude Code" })).toBeVisible();
    await expect(screen.getByRole("button", { name: "Refresh" })).toBeVisible();

    for (const [width, size] of [
      [390, "125%"],
      [320, "200%"],
    ] as const) {
      await browser.setViewport({ width, height: 844 });
      await browser.evaluate(`document.documentElement.style.fontSize = "${size}"`);
      await expect.poll(sidewaysScroll).toBe(0);
    }
  } finally {
    await hub.close();
  }
});

test("[deterministic] the top menu fits on one line at every width", async ({
  browser,
  screen,
}) => {
  const hub = await startDemoHub({ signal: AbortSignal.timeout(110_000) });

  const barFits = () =>
    browser.evaluate<boolean>(`(() => {
      const bar = document.querySelector("header > div");
      const links = [...bar.querySelectorAll("nav a")].filter((link) => link.offsetWidth > 0);
      const tops = new Set(links.map((link) => link.getBoundingClientRect().top));

      return bar.scrollWidth <= bar.clientWidth && tops.size <= 1;
    })()`);

  try {
    await browser.goto(`${hub.url}/limits`);
    await expect(screen.getByRole("heading", { name: "Plan limits" })).toBeVisible();

    for (const width of [320, 768, 911, 912, 1024, 1280, 1600]) {
      await browser.setViewport({ width, height: 844 });
      await expect.poll(barFits).toBe(true);
    }
  } finally {
    await hub.close();
  }
});
