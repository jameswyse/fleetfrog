import { test } from "@e2e-dev/web";
import { expect } from "e2e";

import { startDemoHub } from "../../tools/demo/demoHub.ts";
import { openPage } from "./testFleet.ts";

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
    await screen.getByRole("button", { name: "Filters", exact: true }).click();
    await screen.getByRole("button", { name: "Provider", exact: true }).click();
    await screen.getByRole("button", { name: "Claude Code", exact: true }).click();
    await expect(browser).toHaveURL(/agent=claude-code/);
    await screen.getByRole("button", { name: "Filters, 1 active", expanded: true }).click();
    await expect(
      screen.getByRole("button", { name: "Filters, 1 active", expanded: false }),
    ).toBeVisible();
    await tab("Skills").click();
    await expect(screen.getByRole("heading", { name: "demo-data" })).toBeVisible();
    await expect(screen.getByRole("heading", { name: "checkout-forms" })).toHaveCount(0);
    await tab("Tools").click();
    await screen.getByRole("button", { name: "Failed", exact: true }).click();
    await screen.getByRole("link", { name: /latest failure for Bash with Claude Code/ }).click();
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
    await browser.setViewport({ width: 320, height: 844 });
    await browser.evaluate('document.documentElement.style.fontSize="200%"');
    await expect
      .poll(() => browser.evaluate<number>("document.documentElement.scrollWidth - innerWidth"))
      .toBe(0);

    const figures = await figuresTop();

    for (const name of [/^Filters/, /custom dates$/]) {
      await screen.getByRole("button", { name }).click();
      await expect(screen.getByRole("button", { name, expanded: true })).toBeVisible();
      await expect.poll(figuresTop).toBe(figures);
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
