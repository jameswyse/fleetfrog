import { test } from "@e2e-dev/web";
import { expect } from "e2e";

import { startDemoHub } from "../../tools/demo/demoHub.ts";

test("[deterministic] a session link reveals its exact time and still opens with Enter", async ({
  browser,
  screen,
}) => {
  const hub = await startDemoHub({ signal: AbortSignal.timeout(110_000) });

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

    await browser.evaluate(`(() => {
      const time = document.querySelector("main a time[title]");
      time.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerType: "touch" }));
      time.dispatchEvent(new PointerEvent("click", { bubbles: true, cancelable: true, pointerType: "mouse" }));
    })()`);
    await expect(tip).toHaveText(exact);
    await expect(browser).toHaveURL(/\/sessions$/);
    await link.press("Enter");
    await expect(browser).toHaveURL(/\/sessions\//);
    await expect(tip).toBeHidden();
  } finally {
    await hub.close();
  }
});
