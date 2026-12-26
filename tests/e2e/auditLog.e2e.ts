import { test } from "@e2e-dev/web";
import { expect, type Screen } from "e2e";

import { actionResult, auditDetails, openCheckout } from "./testFleet.ts";

const choice = (screen: Screen, name: string) => screen.getByRole("button", { name, exact: true });

async function openFilter(screen: Screen, field: string) {
  await screen.getByRole("button", { name: /^Filters/, expanded: false }).click();
  await choice(screen, field).click();
}

test("[deterministic] action history opens details and filters by repository and outcome", async ({
  app,
  screen,
  browser,
}) => {
  await openCheckout(app, screen, "dirty-project");
  await screen.getByRole("button", { name: "Fetch", exact: true }).click();
  await actionResult(screen, "Fetch dirty-project")
    .getByRole("link", { name: "See details" })
    .click();
  await expect(auditDetails(screen)).toContainText("dirty-project");
  await auditDetails(screen).getByRole("button", { name: "Close", exact: true }).click();
  await openFilter(screen, "Repository");
  await choice(screen, "dirty-project").press("Space");
  await expect(screen.getByRole("table")).toContainText("dirty-project");
  await choice(screen, "Repository, back to all filters").click();
  await choice(screen, "Outcome").click();
  await choice(screen, "Failed").press("Space");
  await choice(screen, "Failed").press("Escape");
  await expect(choice(screen, "Failed")).toBeHidden();
  await expect(choice(screen, "Remove filter: Failed, outcome")).toBeVisible();
  await expect(screen.getByText("Nothing matches these filters", { exact: true })).toBeVisible();
  await screen.getByRole("button", { name: "Clear filters", exact: true }).click();
  await openFilter(screen, "Repository");
  await expect(choice(screen, "dirty-project")).toHaveAttribute("aria-pressed", "false");
  await choice(screen, "dirty-project").press("Escape");
  await expect(screen.getByRole("table")).toBeVisible();

  await browser.setViewport({ width: 390, height: 300 });

  const entry = screen
    .getByRole("table")
    .getByRole("link", { name: /dirty-project/ })
    .first();

  await entry.click();
  await screen.getByRole("dialog").getByRole("button", { name: "Close", exact: true }).click();
  await expect(entry).toBeFocused();
  await expect(entry).toBeInViewport();
});

test("[deterministic] audit log repository search and machine filter persist in URL", async ({
  app,
  screen,
  browser,
}) => {
  await app.open("/settings/audit-log");
  await openFilter(screen, "Repository");
  await screen
    .getByRole("searchbox", { name: "Find a repository", exact: true })
    .fill("dirty-project");
  await expect(choice(screen, "dirty-project")).toBeVisible();
  await expect(choice(screen, "clean-project")).toHaveCount(0);
  await browser.keyboard.press("Shift+Tab");
  await expect(choice(screen, "Repository, back to all filters")).toBeFocused();
  await browser.keyboard.press("Shift+Tab");
  await expect(choice(screen, "Filters")).toBeFocused();
  await expect(choice(screen, "dirty-project")).toBeVisible();
  await browser.keyboard.press("Escape");
  await expect(choice(screen, "dirty-project")).toHaveCount(0);
  await openFilter(screen, "Machine");
  await choice(screen, "E2E machine").press("Space");
  await browser.reload();
  await openFilter(screen, "Machine, 1 active");
  await expect(choice(screen, "E2E machine")).toHaveAttribute("aria-pressed", "true");
});
