import { expect } from "e2e";

import { button, createProject, testOwner } from "./testOwner.ts";

testOwner(
  "[deterministic] a key opens the search from a text field, and it goes to a project or a session search",
  async ({ fleet, browser, screen }) => {
    await browser.goto(`${fleet.url}/projects`);
    await createProject(screen, "Orchard");

    await browser.goto(`${fleet.url}/sessions`);
    await expect(button(screen, "Search everything")).toHaveAttribute(
      "aria-keyshortcuts",
      process.platform === "darwin" ? "Meta+K" : "Control+K",
    );
    const sessions = screen.getByRole("searchbox", { name: /^Search/ });
    await button(screen, "Search sessions").click();
    await sessions.fill("zinc");
    await sessions.press("ControlOrMeta+k");

    const palette = screen.getByRole("dialog", { name: "Search everything" });
    const input = palette.getByRole("combobox", { name: "Search everything" });
    await expect(input).toBeFocused();
    await input.press("/");
    await expect(input).toHaveValue("/");
    await input.press("Escape");
    await expect(palette).toBeHidden();
    await expect(sessions).toBeFocused();
    await expect(sessions).toHaveValue("zinc");

    await sessions.press("ControlOrMeta+k");
    await input.fill("orhcard");
    await expect(palette.getByRole("option", { name: /^Orchard/ })).toBeVisible();
    await input.press("Enter");
    await expect(screen.getByRole("heading", { name: "Orchard", exact: true })).toBeVisible();
    await expect(palette).toBeHidden();
    const project = await browser.url();

    await button(screen, "Search everything").click();
    await input.fill("hinge");
    await palette.getByRole("option", { name: /^Search what was said/ }).click();
    await expect(sessions).toHaveValue("hinge");
    expect(await browser.url()).not.toContain("hinge");

    await sessions.press("ControlOrMeta+k");
    await input.fill("latch");
    await palette.getByRole("option", { name: /^Search what was said/ }).click();
    await expect(sessions).toHaveValue("latch");
    await expect(sessions).toBeFocused();

    await button(screen, "Search everything").click();
    await palette.getByRole("option", { name: /^Orchard/ }).click();
    await expect(screen.getByRole("heading", { name: "Orchard", exact: true })).toBeVisible();
    expect(await browser.url()).toBe(project);
  },
);
