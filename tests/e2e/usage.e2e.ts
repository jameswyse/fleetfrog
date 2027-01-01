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
    await expect(screen.getByRole("region", { name: "Usage overview" })).toBeVisible();
    const grouping = screen.getByRole("combobox", { name: "Group by" });
    const extra = screen.getByText("Extra for fast", { exact: false });
    await grouping.selectOption("Speed");
    await expect(extra).toBeVisible();
    await expect(screen.getByRole("region", { name: "Usage by speed" })).toBeVisible();
    await expect.poll(sidewaysScroll).toBe(0);
    await grouping.selectOption("Type");
    await expect(screen.getByRole("region", { name: "Usage by type" })).toBeVisible();
    await expect(extra).toBeHidden();
    await expect(screen.getByRole("button", { name: "Export CSV" })).toBeVisible();
    await screen.getByRole("button", { name: "View options" }).click();
    await expect(screen.getByRole("switch", { name: "More details" })).toBeVisible();
    await expect(screen.getByText("Reset columns")).toBeHidden();
    await browser.setViewport({ width: 1000, height: 844 });
    await expect(screen.getByRole("button", { name: "View options" })).toBeHidden();
    await browser.setViewport({ width: 390, height: 844 });
    await expect(screen.getByRole("button", { name: "View options" })).toBeVisible();
    await expect(screen.getByRole("dialog", { name: "View options" })).toBeHidden();
    await enlargeText("125%");
    await expect.poll(sidewaysScroll).toBe(0);
    await expect.poll(overlappingDates).toBe(0);

    await browser.setViewport({ width: 320, height: 844 });
    await enlargeText("200%");
    await expect.poll(sidewaysScroll).toBe(0);
    await expect.poll(overlappingDates).toBe(0);

    const clipped = await browser.evaluate<string[]>(`(() => {
      const period = document.querySelector('main [aria-label="Period"]');
      const {left, right} = period.getBoundingClientRect();
      return [...period.querySelectorAll('button')].filter(b => {
        const box = b.getBoundingClientRect();
        return box.left < left || box.right > right;
      }).map(b => b.textContent);
    })()`);

    expect(clipped).toEqual([]);
    await grouping.selectOption("Model");

    for (const [name, opened] of [
      ["Custom", screen.getByRole("form", { name: "Custom dates" })],
      ["Filters", screen.getByRole("group", { name: "Filter by" })],
      ["View options", screen.getByRole("dialog")],
    ] as const) {
      await screen.getByRole("button", { name, exact: true }).click();
      await expect(opened).toBeVisible();
      await expect.poll(sidewaysScroll).toBe(0);
      await browser.keyboard.press("Escape");
      await expect(opened).toBeHidden();
    }

    await screen.getByRole("button", { name: /^Show only accounts\/fireworks/ }).click();
    await expect(screen.getByRole("button", { name: /^Remove filter: accounts/ })).toBeVisible();
    await expect.poll(sidewaysScroll).toBe(0);

    await browser.goto(`${hub.url}/usage?from=2026-11-20&to=2026-12-20`);
    await expect(screen.getByRole("button", { name: /custom dates$/ })).toBeVisible();
    await enlargeText("200%");
    await expect.poll(sidewaysScroll).toBe(0);
  } finally {
    await hub.close();
  }
});

test("[deterministic] More details stays on for the chosen phone page only", async ({
  browser,
  screen,
}) => {
  const hub = await startDemoHub({ signal: AbortSignal.timeout(110_000) });
  const view = screen.getByRole("button", { name: "View options" });
  const details = screen.getByRole("switch", { name: "More details" });
  const savings = screen.getByText("Saved by caching", { exact: false });

  try {
    await browser.setViewport({ width: 390, height: 844 });
    await browser.goto(`${hub.url}/usage?measure=cost`);
    await view.click();
    await expect(details).not.toBeChecked();
    await details.click();
    await screen.getByRole("button", { name: "Preview", exact: true }).click();
    await expect(savings).toBeVisible();
    await browser.keyboard.press("PageDown");
    await expect(view).not.toBeInViewport();
    await screen.getByRole("button", { name: "Back to options" }).click();
    await screen.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(view).toBeFocused();
    await expect(view).toBeInViewport();
    await expect(savings).toBeHidden();
    await view.click();
    await details.click();
    await screen.getByRole("button", { name: "Apply", exact: true }).click();
    await expect(savings).toBeVisible();
    await browser.reload();
    await expect(savings).toBeVisible();
    await browser.goto(`${hub.url}/fleet`);
    await view.click();
    await expect(details).not.toBeChecked();
    await browser.keyboard.press("Escape");
    await browser.setViewport({ width: 1440, height: 900 });
    await view.click();
    await expect(screen.getByRole("checkbox", { name: "CPU" })).toBeVisible();
    await expect(details).toBeHidden();
  } finally {
    await hub.close();
  }
});

test("[deterministic] project Usage keeps the period buttons clickable with enlarged text", async ({
  browser,
  screen,
}) => {
  const hub = await startDemoHub({ signal: AbortSignal.timeout(110_000) });

  try {
    await browser.setViewport({ width: 1150, height: 900 });
    await browser.goto(`${hub.url}/projects`);
    const project = screen.getByRole("main").getByRole("link", { name: "Lilypad" }).first();
    await expect(project).toBeVisible();
    const url = new URL((await project.getAttribute("href")) ?? "", hub.url);
    url.search = "?tab=usage&by=type&range=week";
    await browser.goto(url.href);
    await browser.evaluate('document.documentElement.style.fontSize = "125%"');
    await expect(screen.getByRole("region", { name: "Usage by type" })).toBeVisible();

    const month = screen.getByRole("button", { name: "30d, Last 30 days" });
    await month.click();
    await expect(month).toHaveAttribute("aria-pressed", "true");
  } finally {
    await hub.close();
  }
});

test("[deterministic] Usage keeps the chosen period for the next visit and other browsers", async ({
  browser,
  screen,
}) => {
  const hub = await startDemoHub({ signal: AbortSignal.timeout(110_000) });

  const period = (name: string) =>
    screen.getByRole("group", { name: "Period" }).getByRole("button", { name });

  const savedSession = async () => (await fetch(`${hub.url}/auth/session`)).text();

  try {
    await browser.goto(`${hub.url}/usage`);
    await expect(period("30d, Last 30 days")).toHaveAttribute("aria-pressed", "true");
    await period("7d, Last 7 days").click();
    await expect(period("7d, Last 7 days")).toHaveAttribute("aria-pressed", "true");
    await expect.poll(savedSession).toContain('"range":"week"');

    await browser.goto(`${hub.url}/usage?range=today`);
    await expect(period("Today")).toHaveAttribute("aria-pressed", "true");

    await browser.evaluate("localStorage.clear()");
    await browser.goto(`${hub.url}/usage`);
    await expect(period("7d, Last 7 days")).toHaveAttribute("aria-pressed", "true");
  } finally {
    await hub.close();
  }
});

test("[deterministic] Back restores the dates in an open Custom filter", async ({
  browser,
  screen,
}) => {
  const hub = await startDemoHub({ signal: AbortSignal.timeout(110_000) });
  const custom = screen.getByRole("button", { name: "Custom", exact: true });
  const from = screen.getByLabel("From", { exact: true });
  const to = screen.getByLabel("To", { exact: true });

  const branch = screen.getByRole("button", {
    name: "Show only fix/sticky-header · fleetfrog",
    exact: true,
  });

  const dates = () =>
    browser.evaluate<readonly [string, string]>(
      `Array.from(document.querySelectorAll('form[aria-label="Custom dates"] input'), (input) => input.value)`,
    );

  try {
    await browser.goto(`${hub.url}/usage?by=branch&range=month`);
    await expect(branch).toBeVisible();
    await custom.click();

    const [initialFrom, initialTo] = await dates();
    await screen.getByRole("button", { name: "Cancel", exact: true }).click();

    await branch.click();
    await custom.click();
    await from.fill("2026-11-02");
    await to.fill("2026-11-20");
    await screen.getByRole("button", { name: "Apply", exact: true }).click();
    await expect(browser).toHaveURL(/from=2026-11-02/);
    await screen.getByRole("button", { name: /custom dates$/ }).click();
    await expect(from).toHaveValue("2026-11-02");
    await browser.back();

    await expect(browser).toHaveURL(/by=branch/);
    await expect(from).toBeFocused();
    await expect(from).toHaveValue(initialFrom);
    await expect(to).toHaveValue(initialTo);
  } finally {
    await hub.close();
  }
});

test("[deterministic] Actions keeps the period separate from coding agent costs", async ({
  browser,
  screen,
}) => {
  const hub = await startDemoHub({ signal: AbortSignal.timeout(110_000) });

  try {
    const yesterday = new Date();
    yesterday.setDate(yesterday.getDate() - 1);
    await browser.clock.setFixedTime(yesterday);
    await browser.setViewport({ width: 390, height: 844 });
    await browser.goto(`${hub.url}/usage?range=week`);
    await screen.getByRole("link", { name: "GitHub Actions" }).click();
    const chart = screen.getByRole("slider", { name: "Daily runner cost" });
    await expect(chart).toHaveAttribute("max", "6");
    await expect(screen.getByRole("region", { name: "Usage overview" })).toBeHidden();
    await screen.getByText("orchard/dashboard", { exact: true }).click();
    await expect(screen.getByText("macOS", { exact: true }).first()).toBeVisible();
    await expect
      .poll(() => browser.evaluate<number>("document.documentElement.scrollWidth - innerWidth"))
      .toBe(0);
    await screen.getByRole("button", { name: "Today" }).click();
    await expect(chart).toHaveAttribute("max", "0");
    await screen.getByRole("link", { name: "Coding agents" }).click();
    await expect(screen.getByRole("region", { name: "Usage overview" })).toBeVisible();
    await expect(screen.getByRole("button", { name: "Today" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(chart).toBeHidden();
  } finally {
    await hub.close();
  }
});
