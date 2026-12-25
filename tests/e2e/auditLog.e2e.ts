import { test } from "@e2e-dev/web";
import { expect, type Screen } from "e2e";

import { actionResult, auditDetails, openCheckout } from "./testFleet.ts";

async function openFilters(screen: Screen) {
  await screen.getByRole("button", { name: /^Filter/, expanded: false }).click();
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
  await openFilters(screen);
  await screen.getByRole("checkbox", { name: "dirty-project", exact: true }).press("Space");
  await expect(screen.getByRole("table")).toContainText("dirty-project");
  await screen.getByRole("checkbox", { name: "Failed", exact: true }).press("Space");
  await screen.getByRole("checkbox", { name: "Failed", exact: true }).press("Escape");
  await expect(screen.getByRole("checkbox", { name: "Failed", exact: true })).toBeHidden();
  await expect(screen.getByText("Nothing matches these filters", { exact: true })).toBeVisible();
  await expect(screen.getByRole("dialog")).toBeHidden();
  await screen.getByRole("button", { name: "Clear filters", exact: true }).click();
  await openFilters(screen);
  await expect(
    screen.getByRole("checkbox", { name: "dirty-project", exact: true }),
  ).not.toBeChecked();
  await screen.getByRole("checkbox", { name: "dirty-project", exact: true }).press("Escape");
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
  await openFilters(screen);
  await screen
    .getByRole("searchbox", { name: "Find a repository", exact: true })
    .fill("dirty-project");
  await expect(screen.getByRole("checkbox", { name: "dirty-project", exact: true })).toBeVisible();
  await expect(screen.getByRole("checkbox", { name: "clean-project", exact: true })).toHaveCount(0);
  await screen.getByRole("checkbox", { name: "E2E machine", exact: true }).press("Space");
  await browser.reload();
  await openFilters(screen);
  await expect(screen.getByRole("checkbox", { name: "E2E machine", exact: true })).toBeChecked();
});
