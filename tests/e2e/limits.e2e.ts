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
    await expect(screen.getByRole("heading", { name: /^Claude/ })).toBeVisible();
    await expect(screen.getByRole("button", { name: "Refresh" })).toBeVisible();

    await expect(screen.getByText("Week, Fable")).toBeVisible();
    await expect(screen.getByText("left under cap", { exact: false })).toBeVisible();
    const reset = screen.getByRole("button", { name: /^Resets in / });
    await reset.click();
    await expect(screen.getByRole("tooltip")).toBeVisible();
    await reset.press("Escape");
    await expect(screen.getByRole("tooltip")).not.toBeVisible();

    const account = screen.getByRole("button", { name: /Checked .*Codex/ });

    await account.press("Enter");
    await expect(
      screen.getByRole("button", { name: /Checked .*Codex/, expanded: true }),
    ).toBeVisible();
    await expect(screen.getByText(/\/\.codex$/).first()).toBeVisible();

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

test("[deterministic] the top menu fits on one line and stays in place while actions run", async ({
  browser,
  screen,
}) => {
  const hub = await startDemoHub({ signal: AbortSignal.timeout(110_000) });

  const bar = () =>
    browser.evaluate<{
      fits: boolean;
      running: boolean;
      settings: boolean;
      hidden: number;
      links: ReadonlyArray<{ left: number; top: number }>;
    }>(`(() => {
      const bar = document.querySelector("header > div");
      const links = [...bar.querySelectorAll("nav a")];
      const shown = links.filter((link) => link.offsetWidth > 0);

      return {
        fits: bar.scrollWidth <= bar.clientWidth,
        running: [...bar.querySelectorAll("a")].some((link) =>
          link.textContent.startsWith("Actions: "),
        ),
        settings: bar.querySelector("a[aria-label='Settings']").offsetWidth > 0,
        hidden: links.length - shown.length,
        links: shown.map((link) => {
          const { left, top } = link.getBoundingClientRect();

          return { left, top };
        }),
      };
    })()`);

  const linesOfLinks = async () => {
    const { fits, hidden, links, settings } = await bar();
    const shown = hidden === 0 ? "all" : "some";

    return {
      fits,
      links: links.length === 0 ? "none" : shown,
      lines: new Set(links.map(({ top }) => top)).size,
      settings,
    };
  };

  try {
    await browser.goto(`${hub.url}/repos/grid`);

    for (const width of [320, 768]) {
      await browser.setViewport({ width, height: 844 });
      await expect(screen.getByRole("button", { name: "Repos, menu" })).toBeVisible();
      await expect.poll(linesOfLinks).toEqual({
        fits: true,
        links: "none",
        lines: 0,
        settings: false,
      });
    }

    for (const width of [1600, 1280, 1024, 1023, 1007, 820]) {
      await browser.setViewport({ width, height: 844 });
      await expect.poll(linesOfLinks).toEqual({
        fits: true,
        links: "all",
        lines: 1,
        settings: true,
      });
    }

    const idle = await bar();
    await screen.getByRole("button", { name: "MacBook Pro, online, MP" }).click();
    await screen.getByRole("button", { name: "Fetch every repository" }).click();
    await expect.poll(bar, { intervals: [50] }).toEqual({ ...idle, running: true });
  } finally {
    await hub.close();
  }
});
