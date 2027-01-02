import { expect } from "e2e";

import { button, testOwner } from "./testOwner.ts";

testOwner(
  "[deterministic] saving a skill closes its editor, and a page named like a file reloads",
  async ({ fleet, browser, screen }) => {
    await browser.goto(`${fleet.url}/skills`);
    await button(screen, "New skill").click();

    const adding = screen.getByRole("dialog", { name: "New skill" });
    await adding.getByRole("textbox", { name: "Name" }).fill("mulch");
    await adding.getByRole("textbox", { name: "Description" }).fill("Use when mulching beds.");
    await adding.getByRole("button", { name: "Add to draft", exact: true }).click();

    const text = screen.getByRole("textbox", { name: "Text of SKILL.md" });
    await text.press("ControlOrMeta+End");
    await text.pressSequentially("Spread it thickly.");
    await button(screen, "Save to draft").click();

    await expect(text).toBeHidden();
    await expect(screen.getByText("Spread it thickly.")).toBeVisible();
    expect(new URL(await browser.url()).pathname).toBe("/skills/set/mulch");

    await screen.getByRole("link", { name: "Publish…", exact: true }).click();
    await button(screen, "Publish v1").click();
    await expect(button(screen, "Publish v1")).toBeHidden();

    await browser.goto(`${fleet.url}/skills/set/mulch`);
    await screen.getByRole("link", { name: "Edit", exact: true }).click();
    await text.press("ControlOrMeta+End");
    await text.pressSequentially(" Water it in.");
    await button(screen, "Save to draft").click();

    await expect(text).toBeHidden();
    await expect(screen.getByText("Spread it thickly. Water it in.")).toBeVisible();

    await browser.goto(`${fleet.url}/skills/set/mulch/edit/SKILL.md`);
    await expect(text).toHaveValue(/Water it in\./u);
    await browser.reload();
    await expect(text).toHaveValue(/Water it in\./u);

    await browser.goto(`${fleet.url}/skills/set/AGENTS.md`);
    await expect(screen.getByText("AGENTS.md isn’t in the set")).toBeVisible();
  },
);
