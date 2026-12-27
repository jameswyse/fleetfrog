import { test } from "@e2e-dev/web";
import { expect } from "e2e";

import { startDemoHub } from "../../tools/demo/demoHub.ts";

test("[deterministic] focus shows a session time and tapping it opens the session", async ({
  browser,
  screen,
}) => {
  const hub = await startDemoHub({ signal: AbortSignal.timeout(110_000) });

  const tap = (selector: string) =>
    browser.evaluate(`(() => {
      const time = document.querySelector("${selector}");
      time.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "touch" }));
      time.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerType: "touch" }));
      time.click();
    })()`);

  try {
    await browser.goto(`${hub.url}/sessions`);
    const time = browser.locator("main a time[title]:visible").first();
    const link = browser.locator("main a:has(time[title]:visible)").first();
    const tip = screen.getByRole("tooltip");
    await expect(time).toBeVisible();
    const exact = await time.getAttribute("title");

    if (!exact) {
      throw new Error("Missing session time");
    }

    await browser.keyboard.press("Tab");
    await link.focus();
    await expect(tip).toHaveText(exact);
    await browser.keyboard.press("Escape");
    await expect(tip).toBeHidden();
    await expect(link).toBeFocused();

    await tap("main a time[title]");
    await expect(browser).toHaveURL(/\/sessions\//);
    await expect(tip).toBeHidden();

    await browser.goto(`${hub.url}/settings/audit-log`);
    const auditTime = browser.locator("main table time[title]").first();
    await expect(auditTime).toBeVisible();
    expect(await auditTime.getAttribute("tabindex")).toBe(null);
    await tap("main table time[title]");
    await expect(tip).toHaveText((await auditTime.getAttribute("title")) ?? "");
  } finally {
    await hub.close();
  }
});
