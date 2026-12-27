import { test } from "@e2e-dev/web";
import { expect } from "e2e";

for (const [held, reason] of [
  ["page", "Still downloading this page."],
  ["repos", "Still waiting for your repos."],
] as const) {
  test(`[deterministic] a slow ${held} request explains the wait and finishes without reloading`, async ({
    app,
    browser,
    screen,
  }) => {
    const page = Promise.withResolvers<void>();
    await browser.route(/\/RepositoriesPage-[^/]+\.js$/, async (route) => {
      await page.promise;
      await route.continue();
    });

    if (held === "repos") {
      await browser.addInitScript(`
        const copies = Promise.withResolvers();
        const { send } = WebSocket.prototype;
        WebSocket.prototype.send = function (data) {
          if (data.includes('"WatchFleet"') && data.includes('"batched"')) {
            copies.promise.then(() => send.call(this, data));
          } else {
            send.call(this, data);
          }
        };
        window.releaseCopies = copies.resolve;
      `);
    }

    await app.open("/repos/grid");
    const connected = screen.getByRole("button", { name: "Connected", exact: true });
    const reload = screen.getByRole("button", { name: "Reload", exact: true });
    const message = screen.getByText(reason, { exact: true });

    try {
      await expect(connected).toBeVisible();

      if (held === "repos") {
        page.resolve();
        await expect(screen.getByRole("heading", { name: "Repos", exact: true })).toBeAttached();
      }

      await expect(browser.locator('main [data-loading="page"]')).toBeAttached();
      await expect(reload).toHaveCount(0);
      await expect(message).toBeVisible();
      await expect(reload).toBeVisible();
      await expect(connected).toBeVisible();

      await browser.evaluate(`() => {
        const draft = document.createElement("textarea");
        draft.value = "Unsaved";
        document.body.append(draft);
      }`);
      await reload.click();

      const saveFirst = screen.getByText("Save or discard your changes, then reload.", {
        exact: true,
      });

      await expect(saveFirst).toBeVisible();
      await reload.click();
      await expect(saveFirst).toBeVisible();
      await expect(browser.locator("body > textarea")).toHaveValue("Unsaved");
    } finally {
      page.resolve();

      if (held === "repos") {
        await browser.evaluate("() => window.releaseCopies()");
      }
    }

    await expect(screen.getByRole("searchbox", { name: "Search repositories" })).toBeVisible();
    await expect(message).toHaveCount(0);
    await expect(screen.getByRole("button", { name: /^Reload/ })).toHaveCount(0);
  });
}
