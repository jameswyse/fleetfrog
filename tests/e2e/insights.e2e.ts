import { test } from "@e2e-dev/web";
import { expect } from "e2e";

import { startDemoHub } from "../../tools/demo/demoHub.ts";
import { openPage } from "./testFleet.ts";

test("[deterministic] Insights leads from a provider's failures to the call in its session", async ({
  browser,
  screen,
}) => {
  const hub = await startDemoHub({ signal: AbortSignal.timeout(110_000) });

  try {
    await browser.goto(`${hub.url}/sessions`);
    await openPage(screen, "Insights");
    await expect(screen.getByRole("heading", { name: "Insights", exact: true })).toBeFocused();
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
    await screen.getByRole("button", { name: "Failed", exact: true }).click();
    await screen.getByRole("link", { name: /latest failure for Bash with Claude Code/ }).click();
    await expect(browser).toHaveURL(/\/sessions\/.+\?at=\d+.*from=insights/);
    await screen.getByRole("link", { name: "Back to Insights" }).click();
    await expect(screen.getByRole("heading", { name: "Models" })).toBeVisible();
    await expect(screen.getByRole("heading", { name: "Week starting" })).toBeVisible();
    await expect(browser).toHaveURL(/agent=claude-code/);
    await screen.getByRole("button", { name: "7d, Last 7 days" }).click();
    await expect(browser).toHaveURL(/range=week/);
    await browser.setViewport({ width: 320, height: 844 });
    await browser.evaluate('document.documentElement.style.fontSize="200%"');
    await expect
      .poll(() => browser.evaluate<number>("document.documentElement.scrollWidth - innerWidth"))
      .toBe(0);
  } finally {
    await hub.close();
  }
});
