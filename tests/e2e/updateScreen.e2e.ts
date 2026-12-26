import { expect } from "e2e";

import { testOwner } from "./testOwner.ts";

const servedVersionIsNew = `
  if (performance.getEntriesByType("navigation")[0]?.type !== "reload") {
    const request = globalThis.fetch;

    globalThis.fetch = (...args) =>
      new Request(...args).url === location.origin + "/"
        ? Promise.resolve(new Response('<script type="module" src="/new.js"></script>'))
        : request(...args);
  }
`;

testOwner(
  "[deterministic] a page left open through an update shows the update screen, then the new version at the same place",
  async ({ fleet, browser, screen }) => {
    await browser.addInitScript(servedVersionIsNew);
    await browser.setViewport({ width: 390, height: 320 });
    await browser.goto(`${fleet.url}/fleet`);
    await expect(screen.getByRole("link", { name: "E2E clone machine" })).toBeVisible();

    const scrolled = () => browser.evaluate<number>("() => Math.round(scrollY)");
    const update = screen.getByRole("dialog", { name: "FleetFrog is restarting" });

    await browser.evaluate("() => scrollTo(0, 150)");
    await expect.poll(scrolled).toBe(150);

    await fleet.stopHub();
    await expect(update).toBeVisible({ timeout: 15_000 });
    await fleet.startHub();
    await expect(update).toBeHidden({ timeout: 15_000 });

    await expect
      .poll(() =>
        browser.evaluate<string>('() => performance.getEntriesByType("navigation")[0].type'),
      )
      .toBe("reload");
    await expect.poll(scrolled).toBe(150);
    expect(await browser.evaluate<string>("() => location.pathname")).toBe("/fleet");
  },
);
