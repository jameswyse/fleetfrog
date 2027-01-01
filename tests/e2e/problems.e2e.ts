import { test } from "@e2e-dev/web";
import { expect } from "e2e";

import { startDemoHub } from "../../tools/demo/demoHub.ts";
import { actionConfirmation } from "./testFleet.ts";

test("[deterministic] browse and act on project problems without leaving the list", async ({
  browser,
  screen,
}) => {
  const hub = await startDemoHub({ signal: AbortSignal.timeout(110_000) });

  try {
    await browser.goto(hub.url + "/projects");
    const tab = screen.getByRole("link", { name: /^Problems 5$/ });
    await tab.click();
    const title = screen.getByRole("button", { name: /^The API guide/ });
    const search = screen.getByRole("searchbox", { name: "Search problems" });

    const choose = async (field: RegExp, option: string) => {
      const filters = screen.getByRole("button", { name: /^Filters/ });
      await filters.click();
      await screen.getByRole("button", { name: field }).click();
      await screen.getByRole("button", { name: option, exact: true }).click();
      await filters.click();
    };

    await choose(/^Project$/, "Lilypad");
    await screen.getByRole("button", { name: "Search problems" }).click();
    await search.fill("config/staging");
    await expect(screen.getByText("1 problem", { exact: true })).toBeVisible();
    await title.click();
    await expect(screen.getByText(/Use the address in config\/staging/)).toBeVisible();
    await screen.getByRole("button", { name: /^Mark fixed: The API guide/ }).click();
    await expect(screen.getByRole("link", { name: /^Problems 4$/ })).toBeVisible();
    await expect(title).toBeHidden();
    await choose(/^Status(?:,|$)/, "Fixed");
    await title.click();
    await screen.getByRole("button", { name: /^Reopen: The API guide/ }).click();
    await expect(tab).toBeVisible();
    await search.fill("");
    await search.press("Escape");
    await choose(/^Status(?:,|$)/, "Not worth fixing");
    await expect(screen.getByRole("button", { name: /^The first type check/ })).toBeVisible();
    await choose(/^Status(?:,|$)/, "Open");
    await title.click();
    await screen.getByRole("button", { name: "Merge into…" }).click();
    await screen.getByRole("searchbox", { name: "Search open problems" }).fill("shop");
    await screen.getByRole("radio", { name: /^The staging shop/ }).click();
    await screen.getByRole("button", { name: "Merge problems" }).click();
    await expect(title).toBeHidden();
    await screen.getByRole("button", { name: /^The staging shop/ }).click();
    await expect(screen.getByText(/Use the address in config\/staging/)).toBeVisible();

    const lineBreaks = await browser.evaluate(`() => {
      const workaround = [...document.querySelectorAll("main p")].find(p => p.textContent.includes("config/staging"));
      return workaround && getComputedStyle(workaround).whiteSpace;
    }`);

    expect(lineBreaks).toBe("pre-line");

    await screen.getByRole("button", { name: /^The webhook delivery/ }).click();
    await screen.getByRole("button", { name: "Merge into…" }).click();
    const destination = screen.getByRole("radio", { name: /^The staging shop/ });
    const find = screen.getByRole("searchbox", { name: "Search open problems" });
    await find.fill("API guide");
    await expect(destination).toBeVisible();
    await find.fill("config/staging");
    await expect(destination).toBeVisible();
    await screen.getByRole("button", { name: "Cancel", exact: true }).click();
    await screen.getByRole("button", { name: "Undo", exact: true }).click();
    await expect(title).toBeVisible();
  } finally {
    await hub.close();
  }
});

test("[deterministic] post, correct and delete a problem update without reporting it again", async ({
  browser,
  screen,
}) => {
  const hub = await startDemoHub({ signal: AbortSignal.timeout(110_000) });

  try {
    await browser.goto(hub.url + "/projects");
    await screen.getByRole("link", { name: /^Problems 5$/ }).click();
    const problem = screen.getByRole("button", { name: /^pnpm seed fails/ });
    await problem.click();
    await screen.getByRole("button", { name: /^Add update: pnpm seed/ }).click();
    const field = screen.getByRole("textbox", { name: "New update" });
    await field.fill("Check the fix in #42");
    await screen.getByRole("button", { name: /^The webhook delivery/ }).click();
    await problem.click();
    await expect(field).toHaveValue("Check the fix in #42");
    await screen.getByRole("button", { name: "Merge into…" }).click();
    await screen.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(field).toHaveValue("Check the fix in #42");
    await screen.getByRole("button", { name: "Post update" }).click();
    await screen.getByRole("button", { name: "Edit update: Check the fix in #42" }).click();
    await screen.getByRole("textbox", { name: "Edit update" }).fill("Check the fix in #43");
    await screen.getByRole("button", { name: "Save changes" }).click();
    await screen.getByRole("button", { name: "Delete update: Check the fix in #43" }).click();
    await screen.getByRole("button", { name: "Delete update", exact: true }).click();
    const updates = screen.getByRole("list", { name: "Updates" });
    await expect(updates.getByText("Check the fix in #43", { exact: true })).toBeHidden();
    const row = screen.getByRole("listitem").filter({ has: problem });
    await expect(row).toContainText("2 updates");
    await expect(screen.getByRole("link", { name: /^Problems 5$/ })).toBeVisible();

    await row.getByRole("link", { name: /^Lilypad\b/ }).click();
    const add = screen.getByRole("button", { name: /^Add update: The webhook/ });
    await add.click();
    await expect(field).toBeFocused();

    const nativeMenu = await browser.evaluate(`() => {
      const field = document.activeElement;
      return field instanceof HTMLTextAreaElement && field.dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 })
      );
    }`);

    expect(nativeMenu).toBe(true);
    await field.press("Shift+F10");
    await expect(field).toBeFocused();
    await expect(screen.getByRole("menuitem", { name: "Mark fixed" })).toBeHidden();
    await field.fill("Try the new queue in #83.");
    const more = screen.getByRole("button", { name: /^More actions for The webhook/ });

    if (await more.isVisible()) {
      await more.click();
      await screen.getByRole("button", { name: "Merge into…" }).click();
    } else {
      await screen.getByRole("button", { name: /^Merge The webhook/ }).click();
    }

    const merge = await actionConfirmation(screen, "Merge duplicate problem");
    await merge.getByRole("button", { name: "Cancel" }).click();
    await expect(field).toHaveValue("Try the new queue in #83.");
    await screen.getByRole("button", { name: "Post update" }).click();
    const remove = screen.getByRole("button", { name: /^Delete update: Try the new queue/ });
    await expect(remove).toBeVisible();
    await expect(add).toBeFocused();
    await remove.click();
    await screen.getByRole("button", { name: "Delete update", exact: true }).click();
    await expect(remove).toBeHidden();
    await expect(add).toBeFocused();
  } finally {
    await hub.close();
  }
});
