import { test } from "@e2e-dev/web";
import { expect } from "e2e";

import { startDemoHub } from "../../tools/demo/demoHub.ts";

test("[deterministic] Usage fits a small screen with large text", async ({ browser, screen }) => {
  const hub = await startDemoHub({ signal: AbortSignal.timeout(110_000) });

  const enlargeText = (size: string) =>
    browser.evaluate(`document.documentElement.style.fontSize = "${size}"`);

  const sidewaysScroll = () =>
    browser.evaluate<number>("document.documentElement.scrollWidth - innerWidth");

  const shownDates = () =>
    browser.evaluate<number>(
      `document.querySelectorAll("[aria-label='Usage overview'] svg text").length`,
    );

  const overlappingDates = () =>
    browser.evaluate<number>(`(() => {
      const dates = [...document.querySelectorAll("[aria-label='Usage overview'] svg text")]
        .map((date) => date.getBoundingClientRect())
        .filter(({ width }) => width > 0);

      return dates.filter(({ left }, index) => index > 0 && left < dates[index - 1].right).length;
    })()`);

  try {
    await browser.setViewport({ width: 1440, height: 900 });
    await browser.goto(`${hub.url}/usage?range=week`);
    await expect.poll(shownDates).toBe(7);
    await expect.poll(overlappingDates).toBe(0);

    await browser.goto(`${hub.url}/usage`);
    await expect.poll(shownDates).toBeGreaterThanOrEqual(10);
    await expect.poll(overlappingDates).toBe(0);
    const roomyDates = await shownDates();

    await browser.setViewport({ width: 390, height: 844 });
    await expect.poll(shownDates).toBeLessThan(roomyDates);
    await expect.poll(shownDates).toBeGreaterThan(1);
    await expect.poll(overlappingDates).toBe(0);

    await browser.setViewport({ width: 390, height: 844 });
    await browser.goto(`${hub.url}/usage`);
    await expect(screen.getByRole("heading", { name: "Plan limits" })).toBeVisible();
    await expect(screen.getByRole("region", { name: "Usage overview" })).toBeVisible();
    await enlargeText("125%");
    await expect.poll(sidewaysScroll).toBe(0);
    await expect.poll(overlappingDates).toBe(0);

    await browser.setViewport({ width: 320, height: 844 });
    await enlargeText("200%");
    await expect.poll(sidewaysScroll).toBe(0);
    await expect.poll(overlappingDates).toBe(0);

    for (const name of [/^Time range/, /^Filter/, "View options"]) {
      await screen.getByRole("button", { name }).click();
      await expect(screen.getByRole("dialog")).toBeVisible();
      await expect.poll(sidewaysScroll).toBe(0);
      await browser.keyboard.press("Escape");
      await expect(screen.getByRole("dialog")).toBeHidden();
    }

    await screen.getByRole("combobox", { name: "Group by" }).selectOption("Model");
    await screen.getByRole("button", { name: /^Show only accounts\/fireworks/ }).click();
    await expect(screen.getByRole("button", { name: /^Remove model filter/ })).toBeVisible();
    await expect.poll(sidewaysScroll).toBe(0);

    await browser.goto(`${hub.url}/usage?from=2026-11-20&to=2026-12-20`);
    await expect(screen.getByRole("button", { name: /^Time range, / })).toBeVisible();
    await enlargeText("200%");
    await expect.poll(sidewaysScroll).toBe(0);
  } finally {
    await hub.close();
  }
});

test("[deterministic] Usage keeps the chosen period for the next visit and other browsers", async ({
  browser,
  screen,
}) => {
  const hub = await startDemoHub({ signal: AbortSignal.timeout(110_000) });
  const period = (name: string) => screen.getByRole("button", { name: `Time range, ${name}` });
  const savedSession = async () => (await fetch(`${hub.url}/auth/session`)).text();

  try {
    await browser.goto(`${hub.url}/usage`);
    await period("Last 30 days").click();
    await screen.getByRole("button", { name: "Last 7 days", exact: true }).click();
    await expect(period("Last 7 days")).toBeVisible();
    await expect.poll(savedSession).toContain('"range":"week"');

    await browser.goto(`${hub.url}/usage?range=today`);
    await expect(period("Today")).toBeVisible();

    await browser.evaluate("localStorage.clear()");
    await browser.goto(`${hub.url}/usage`);
    await expect(period("Last 7 days")).toBeVisible();
  } finally {
    await hub.close();
  }
});
