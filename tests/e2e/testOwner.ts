import { test } from "@e2e-dev/web";
import { expect } from "e2e";

import { owner, startEnvironment } from "../../tools/e2e/environment.ts";

import type { Screen } from "e2e";

export const testOwner = test.extend<{
  fleet: { url: string; directory: string };
}>({
  fleet: async ({ browser, screen }, use) => {
    const fleet = await startEnvironment(AbortSignal.timeout(90_000), "owner");

    try {
      await browser.goto(`${fleet.url}/login`);
      await screen.getByRole("textbox", { name: "Email", exact: true }).fill(owner.email);
      await screen.getByLabel("Password", { exact: true }).fill(owner.password);
      await screen.getByRole("button", { name: "Sign in", exact: true }).click();
      await expect(
        screen.getByRole("button", { name: "Account menu for E2E owner" }),
      ).toBeVisible();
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
