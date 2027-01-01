import { test } from "@e2e-dev/web";
import { expect } from "e2e";

import { owner, startEnvironment } from "../../tools/e2e/environment.ts";

import type { Screen } from "e2e";

import type { OwnerFleet } from "../../tools/e2e/environment.ts";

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

export function createOwnerTest(prepare?: (directory: string) => void) {
  return test.extend<{ fleet: OwnerFleet }>({
    fleet: async ({ browser, screen }, use) => {
      const fleet = await startEnvironment(AbortSignal.timeout(90_000), async (ownerFleet) => {
        await browser.goto(ownerFleet.url);
        await setUpOwner({ fleet: ownerFleet, screen });
        prepare?.(ownerFleet.directory);
        const cookies = await browser.cookies(ownerFleet.url);

        return cookies.map(({ name, value }) => `${name}=${value}`).join("; ");
      });

      try {
        await use(fleet);
      } finally {
        await fleet.close();
      }
    },
  });
}

export const testOwner = createOwnerTest();

export function button(screen: Screen, name: string) {
  return screen.getByRole("button", { name, exact: true });
}

export function link(screen: Screen, name: string) {
  return screen.getByRole("link", { name, exact: true });
}

export async function chooseLayout(screen: Screen, name: string) {
  const options = button(screen, "View options");
  await expect(options).toBeVisible();
  const choice = button(screen, name);

  if (await choice.isVisible()) {
    await choice.click();
    await expect(choice).toHaveAttribute("aria-pressed", "true");
  } else {
    await options.click();
    const details = screen.getByRole("switch", { name: "More details" });

    if ((await details.isVisible()) && (await details.getAttribute("aria-checked")) === "false") {
      await details.click();
    }

    await screen.getByRole("dialog").getByText(name, { exact: true }).click();
    await button(screen, "Apply").click();
  }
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

export function projectReposTab(screen: Screen, count: number) {
  return screen
    .getByRole("navigation", { name: "Project", exact: true })
    .getByRole("link", { name: `Repos ${count}`, exact: true });
}

export async function linkRepository(screen: Screen, name: string) {
  await button(screen, "Link repos").click();
  await screen.getByRole("checkbox", { name: new RegExp(`^${RegExp.escape(name)} `) }).check();
  await screen
    .getByRole("dialog", { name: "Link repos" })
    .getByRole("button", { name: "Link repos", exact: true })
    .click();
}
