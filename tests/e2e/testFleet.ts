import { expect } from "e2e";
import { Effect, Option, Stream } from "effect";

import { fleetsFrom } from "../../packages/protocol/src/domain/fleetChange.ts";
import { iconHeader, iconVersion } from "../../packages/protocol/src/domain/savedIcon.ts";
import { dashboardUrl, withDashboard } from "../../tools/e2e/dashboard.ts";

import type { Browser } from "@e2e-dev/web";
import type { App, Screen } from "e2e";

export async function openCheckout(app: App, screen: Screen, name: string) {
  await app.open("/repos/grid");
  const row = screen.getByRole("row", { name: new RegExp(`^${RegExp.escape(name)} `) });
  await row.getByRole("button", { name: /main/ }).first().click();
  await expect(
    screen.getByRole("button", { name: "More actions for this checkout" }),
  ).toBeVisible();
}

function startingWith(text: string) {
  return new RegExp(`^${RegExp.escape(text)}(?: |$)`);
}

export async function stateFilter(screen: Screen, name: string) {
  await screen.getByRole("button", { name: /^Filters/, expanded: false }).click();

  return screen
    .getByRole("group", { name: "State" })
    .last()
    .getByRole("button", { name: startingWith(name) });
}

export const actionResult = (screen: Screen, action: string) =>
  screen.getByRole("dialog", { name: startingWith(action) });

export const notificationGapAbove = (browser: Browser, buttons: string) =>
  browser.evaluate<number>(`
    document.querySelector(${JSON.stringify(buttons)}).getBoundingClientRect().top -
      Math.max(...[...document.querySelectorAll(".toast:not([data-limited])")].map(
        (toast) => toast.getBoundingClientRect().bottom,
      ))
  `);

export async function actionConfirmation(screen: Screen, name: string | RegExp) {
  const confirmation = screen.getByRole("dialog", { name, exact: true });
  await expect(confirmation).toBeVisible();
  await expect(screen.getByRole("dialog")).toHaveCount(1);

  return confirmation;
}

export const auditDetails = (screen: Screen) =>
  screen
    .getByRole("dialog")
    .filter({ has: screen.getByRole("button", { name: "Close", exact: true }) });

export function switchMenuItem(screen: Screen, branch: string) {
  return screen.getByRole("button", { name: startingWith(`Switch to ${branch}`) });
}

export async function switchBranch(screen: Screen, branch: string) {
  await screen.getByRole("button", { name: "Switch branch", exact: true }).click();
  await switchMenuItem(screen, branch).click();
}

export function selectedWorkingTree(screen: Screen, branch: string) {
  return screen
    .getByRole("region", { name: "Selected folder" })
    .getByRole("heading", { name: branch, exact: true });
}

export async function mainNavigation(screen: Screen) {
  await expect(screen.getByRole("banner")).toBeVisible();

  const menu = screen.getByRole("button", { name: /^(Menu|.+, menu)$/ });

  if (await menu.isVisible()) {
    await menu.click();
  }

  return screen.getByRole("navigation", { name: "Main", exact: true });
}

export async function settingsNavigation(screen: Screen) {
  const settings = screen.getByRole("navigation", { name: "Settings", exact: true });

  await expect(settings).toBeVisible();

  const closedList = settings.getByRole("button", {
    name: "All settings",
    exact: true,
    expanded: false,
  });

  if (await closedList.isVisible()) {
    await closedList.click();
  }

  return settings;
}

export async function openPage(screen: Screen, name: string) {
  await (await mainNavigation(screen)).getByRole("link", { name, exact: true }).click();
}

export async function openSettingsStart(screen: Screen) {
  const banner = screen.getByRole("banner");
  const icon = banner.getByRole("link", { name: "Settings", exact: true });

  await expect(banner).toBeVisible();

  if (await icon.isVisible()) {
    await icon.click();
  } else {
    await openPage(screen, "Settings");
  }
}

export async function openSettings(screen: Screen, name: string) {
  await openSettingsStart(screen);
  await (await settingsNavigation(screen)).getByRole("link", { name, exact: true }).click();
}

export function fleetSnapshot() {
  return withDashboard(dashboardUrl(), (client) =>
    client
      .WatchFleet(undefined, { headers: { [iconHeader]: iconVersion } })
      .pipe(fleetsFrom, Stream.runHead, Effect.map(Option.getOrThrow)),
  );
}

export async function machineSettings(app: App, screen: Screen) {
  await app.open("/fleet");
  await screen.getByRole("link", { name: "E2E machine", exact: true }).click();
  await screen
    .getByRole("navigation", { name: "Machine", exact: true })
    .getByRole("link", { name: "Settings", exact: true })
    .click();
  await expect(screen.getByRole("textbox", { name: "Display name" })).toHaveValue("E2E machine");
}

export function cleanupEntry(screen: Screen, name: string) {
  return screen.getByRole("listitem").filter({ has: screen.getByText(name, { exact: true }) });
}

export async function pickEntryAction(screen: Screen, name: string, action: string) {
  await cleanupEntry(screen, name)
    .getByRole("button", { name: `Actions for ${name} on E2E machine`, exact: true })
    .click();
  await screen.getByRole("menuitem", { name: action, exact: true }).click();
}
