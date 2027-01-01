import { test } from "@e2e-dev/web";
import { expect } from "e2e";

import { startDemoHub } from "../../tools/demo/demoHub.ts";
import { openPage } from "./testFleet.ts";

test("[deterministic] phone Insights keeps sessions and reports in reach with totals folded", async ({
  browser,
  screen,
}) => {
  const hub = await startDemoHub({ signal: AbortSignal.timeout(110_000) });
  const totals = screen.getByRole("region", { name: "Activity totals" });
  const toggle = totals.getByRole("button", { name: "More totals" });
  const sessions = totals.getByRole("link", { name: /\d+ sessions?$/ });
  const calls = totals.getByText("Tool calls", { exact: true });

  try {
    await browser.setViewport({ width: 390, height: 844 });
    await browser.goto(hub.url + "/insights?range=week");
    await expect(sessions).toBeVisible();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(calls).toBeHidden();
    await toggle.click();
    await expect(calls).toBeVisible();
    await expect(sessions).toBeVisible();
    await browser.setViewport({ width: 320, height: 844 });
    await browser.evaluate('document.documentElement.style.fontSize = "200%"');
    await expect
      .poll(() => browser.evaluate<number>("document.documentElement.scrollWidth - innerWidth"))
      .toBe(0);
    const reports = screen.getByRole("navigation", { name: "Insights" });
    const overview = reports.getByRole("link", { name: "Overview" });
    await expect(overview).toBeInViewport({ ratio: 1 });
    await overview.press("Tab");

    for (const label of ["Turns & models", "Tools", "Skills"]) {
      const link = reports.getByRole("link", { name: label, exact: true });
      await expect(link).toBeFocused();
      await expect(link).toBeInViewport({ ratio: 1 });
      await link.press("Tab");
    }

    await toggle.press("Enter");
    await expect(calls).toBeHidden();
    await browser.evaluate('document.documentElement.style.fontSize = "100%"');
    await browser.setViewport({ width: 640, height: 844 });
    await expect(toggle).toBeHidden();
    await expect(calls).toBeVisible();
    await browser.setViewport({ width: 320, height: 844 });
    await expect(calls).toBeHidden();
    await sessions.click();
    await expect(browser).toHaveURL(/\/sessions\?.*from=.*to=/);
  } finally {
    await hub.close();
  }
});

test("[deterministic] Insights leads from a provider's failures to the call in its session", async ({
  browser,
  screen,
}) => {
  const hub = await startDemoHub({ signal: AbortSignal.timeout(110_000) });

  const figuresTop = () =>
    browser.evaluate<number>(
      "document.querySelector('main h2').getBoundingClientRect().top + scrollY",
    );

  try {
    await browser.goto(`${hub.url}/sessions`);
    await openPage(screen, "Insights");
    await expect(screen.getByRole("heading", { name: "Insights", exact: true })).toBeFocused();

    const tab = (name: string) =>
      screen.getByRole("navigation", { name: "Insights" }).getByRole("link", { name, exact: true });

    await expect(screen.getByRole("heading", { name: "Time worked" })).toBeVisible();
    await expect(screen.getByRole("link", { name: "Usage", exact: true }).last()).toBeVisible();
    await tab("Skills").press("Enter");
    await expect(browser).toHaveURL(/tab=skills/);
    await screen.getByRole("button", { name: "Repeats", exact: true }).press("Enter");
    await expect(browser).toHaveURL(/skillSort=repeats/);
    await screen.getByRole("link", { name: /Open a repeat load of checkout-forms/ }).click();
    await expect(browser).toHaveURL(/\/sessions\/.+\?at=\d+.*from=insights/);
    const timeline = screen.getByRole("link", { name: "Timeline", exact: true });
    await timeline.press("Enter");
    await expect(timeline).toHaveAttribute("aria-current", "page");
    await expect(timeline).toBeFocused();
    await expect(screen.getByRole("button", { name: "Reply (step 1)", exact: true })).toBeVisible();
    await expect(screen.getByRole("button", { name: "Reply (step 2)", exact: true })).toBeVisible();
    await screen.getByRole("link", { name: "Back to Insights" }).click();
    await expect(browser).toHaveURL(/skillSort=repeats/);
    await tab("Turns & models").click();
    await screen.getByRole("button", { name: "Week", exact: true }).press("Enter");
    await expect(screen.getByRole("heading", { name: "Week starting" })).toBeVisible();
    const closed = await figuresTop();
    await screen.getByRole("button", { name: "Filters", exact: true }).click();
    await expect.poll(figuresTop).toBeGreaterThan(closed);
    const phone = await browser.evaluate<boolean>("matchMedia('(width < 47rem)').matches");
    const beforeProvider = await figuresTop();
    const beforeScroll = await browser.evaluate<number>("scrollY");
    await screen.getByRole("button", { name: "Provider", exact: true }).click();
    const provider = screen.getByRole("button", { name: "Claude", exact: true });
    await expect(provider).toBeVisible();
    const opened = phone ? await figuresTop() : beforeProvider;
    const scroll = phone ? await browser.evaluate<number>("scrollY") : beforeScroll;
    await provider.click();
    await expect(browser).toHaveURL(/agent=claude-code/);
    await expect(provider).toBeFocused();
    await expect.poll(figuresTop).toBe(opened);
    expect(await browser.evaluate<number>("scrollY")).toBe(scroll);
    await screen.getByRole("button", { name: "Filters, 1 active", expanded: true }).click();
    await expect(
      screen.getByRole("button", { name: "Filters, 1 active", expanded: false }),
    ).toBeVisible();
    await tab("Skills").click();
    await expect(screen.getByRole("heading", { name: "demo-data" })).toBeVisible();
    await expect(screen.getByRole("heading", { name: "checkout-forms" })).toHaveCount(0);
    await tab("Tools").click();
    await screen.getByRole("button", { name: "Failed", exact: true }).click();
    await screen.getByRole("link", { name: /latest failure for Bash with Claude/ }).click();
    await expect(browser).toHaveURL(/\/sessions\/.+\?at=\d+.*from=insights/);
    await screen.getByRole("link", { name: "Back to Insights" }).click();
    await expect(browser).toHaveURL(/tab=tools/);
    await tab("Turns & models").click();
    await expect(screen.getByRole("heading", { name: "Models" })).toBeVisible();
    await expect(screen.getByRole("heading", { name: "Week starting" })).toBeVisible();
    await expect(browser).toHaveURL(/agent=claude-code/);
    await screen.getByRole("button", { name: "7d, Last 7 days" }).click();
    await expect(browser).toHaveURL(/range=week/);
    await screen.getByRole("button", { name: "Custom", exact: true }).click();
    await screen.getByLabel("From").fill("2026-11-02");
    await screen.getByRole("button", { name: "Apply" }).click();
    await expect(browser).toHaveURL(/from=2026-11-02/);
    await expect(browser).toHaveURL(/agent=claude-code/);
    await expect(browser).not.toHaveURL(/range=/);
    await screen.getByRole("button", { name: /^Remove filter: Claude/ }).click();
    await expect(browser).not.toHaveURL(/agent=/);
    await browser.setViewport({ width: 320, height: 844 });
    await browser.evaluate('document.documentElement.style.fontSize="200%"');

    const sidewaysScroll = () =>
      browser.evaluate<number>("document.documentElement.scrollWidth - innerWidth");

    const clearOfContent = () =>
      browser.evaluate<boolean>(`(() => {
          const editor = document.querySelector('main [aria-label="Filter by"], main form[aria-label="Custom dates"]');
          const tabs = document.querySelector('main nav[aria-label="Insights"]').getBoundingClientRect();
          const figures = document.querySelector("main h2").getBoundingClientRect();
          const panel = editor.getBoundingClientRect();
          return tabs.bottom <= panel.top && panel.bottom <= figures.top;
        })()`);

    await expect.poll(sidewaysScroll).toBe(0);
    const figures = await figuresTop();

    for (const name of [/^Filters/, /custom dates$/]) {
      await screen.getByRole("button", { name }).click();
      await expect(screen.getByRole("button", { name, expanded: true })).toBeVisible();
      await expect.poll(clearOfContent).toBe(true);
      await expect.poll(figuresTop).toBeGreaterThan(figures);
      await expect.poll(sidewaysScroll).toBe(0);
      await browser.keyboard.press("Escape");
      await expect(screen.getByRole("button", { name, expanded: false })).toBeVisible();
      await expect.poll(figuresTop).toBe(figures);
    }

    await browser.setViewport({ width: 1280, height: 800 });
    await browser.goto(`${hub.url}/sessions`);
    await screen.getByRole("link", { name: /^A customer's endpoint was down/ }).click();
    await browser.evaluate("window.scrollTo(0, document.documentElement.scrollHeight)");
    await timeline.press("Enter");
    await expect(screen.getByRole("heading", { name: "Whole session", exact: true })).toBeVisible();
    await expect(timeline).toBeFocused();
    await expect(timeline).toBeInViewport();
    await browser.back();
    await expect(screen.getByRole("link", { name: "Conversation", exact: true })).toHaveAttribute(
      "aria-current",
      "page",
    );
  } finally {
    await hub.close();
  }
});
