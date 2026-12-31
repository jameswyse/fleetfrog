import { test } from "@e2e-dev/web";
import { expect } from "e2e";

import { startDemoHub } from "../../tools/demo/demoHub.ts";

test("[deterministic] review one package cache on a phone without losing the machine or selecting another cache", async ({
  browser,
  screen,
}) => {
  const hub = await startDemoHub({ signal: AbortSignal.timeout(110_000) });
  const button = (name: string) => screen.getByRole("button", { name, exact: true });

  const checkWidth = async () => {
    expect(
      await browser.evaluate<number>("document.documentElement.scrollWidth - innerWidth"),
    ).toBe(0);
  };

  try {
    await browser.setViewport({ width: 320, height: 844 });
    await browser.goto(hub.url + "/repos/clean-up");
    await browser.evaluate('document.documentElement.style.fontSize = "200%"');
    await screen.getByRole("checkbox", { name: /^MacBook Pro/ }).check();
    await button("Measure 1 machine").click();
    await button("Package caches").click();
    const box = screen.getByRole("checkbox", { name: /MacBook Pro, pnpm store/ });
    await expect(box).not.toBeChecked();
    await expect(button("Review caches")).toBeDisabled();
    await checkWidth();
    await box.check();
    await button("Review 1 cache").click();
    await expect(screen.getByText("pnpm store prune")).toBeVisible();
    await expect(screen.getByText("MacBook Pro", { exact: true })).toBeVisible();
    await checkWidth();
    await button("Back to selection").click();
    await expect(box).toBeChecked();
    await button("Review 1 cache").click();
    await button("Remove unused packages").click();
    await expect(screen.getByText("Unused packages removed")).toBeVisible();
    await checkWidth();
    await button("Done").click();
    await expect(button("Measure 1 machine")).toBeVisible();
  } finally {
    await hub.close();
  }
});
