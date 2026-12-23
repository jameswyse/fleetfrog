import { test } from "@e2e-dev/web";
import { expect } from "e2e";

import { owner, startEnvironment } from "../../tools/e2e/environment.ts";

import type { Screen } from "e2e";

type OwnerFleet = Omit<Awaited<ReturnType<typeof startEnvironment>>, "close">;

export async function setUpOwner({ fleet, screen }: { fleet: OwnerFleet; screen: Screen }) {
  await expect(screen.getByRole("heading", { name: "Set up your account" })).toBeVisible();
  await screen.getByRole("textbox", { name: "Set-up code" }).fill(await fleet.createSetUpCode());
  await screen.getByRole("textbox", { name: "Your name" }).fill(owner.displayName);
  await screen.getByRole("textbox", { name: "Your email" }).fill(owner.email);
  await screen.getByLabel("Password", { exact: true }).fill(owner.password);
  await screen.getByLabel("Confirm password", { exact: true }).fill(owner.password);
  await screen.getByRole("button", { name: "Set up account", exact: true }).click();
  await expect(screen.getByRole("button", { name: "Account menu for E2E owner" })).toBeVisible();
}

export const testOwner = test.extend<{ fleet: OwnerFleet }>({
  fleet: async ({ browser, screen }, use) => {
    const fleet = await startEnvironment(AbortSignal.timeout(90_000), "owner");

    try {
      await browser.goto(fleet.url);
      await setUpOwner({ fleet, screen });
      await use(fleet);
    } finally {
      await fleet.close();
    }
  },
});

export function button(screen: Screen, name: string) {
  return screen.getByRole("button", { name, exact: true });
}

export function link(screen: Screen, name: string) {
  return screen.getByRole("link", { name, exact: true });
}

export async function showProjectList(screen: Screen) {
  const toggle = button(screen, "Project list");

  if (await toggle.isVisible()) {
    await toggle.click();
  }
}

export async function createProject(screen: Screen, name: string) {
  await button(screen, "Create project").click();
  const dialog = screen.getByRole("dialog", { name: "Create project" });
  await dialog.getByRole("textbox", { name: "Project name" }).fill(name);
  await dialog.getByRole("button", { name: "Create project", exact: true }).click();
  await expect(screen.getByRole("heading", { name, exact: true })).toBeVisible();
}

export async function linkRepository(screen: Screen, name: string) {
  await button(screen, "Link repositories").click();
  await screen.getByRole("checkbox", { name: new RegExp(`^${RegExp.escape(name)} `) }).check();
  await button(screen, "Link repositories").click();
}
