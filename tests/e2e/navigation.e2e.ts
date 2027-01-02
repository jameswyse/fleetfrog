import { test } from "@e2e-dev/web";
import { expect } from "e2e";

import { startDemoHub } from "../../tools/demo/demoHub.ts";
import {
  actionConfirmation,
  mainNavigation,
  openCheckout,
  openPage,
  openSettingsStart,
  stateFilter,
} from "./testFleet.ts";

test("[deterministic] search shortcut, empty results and URL survive reload", async ({
  app,
  screen,
  browser,
}) => {
  await app.open("/repos/grid");
  await screen.getByRole("heading", { name: "Repos", exact: true }).press("/");
  const search = screen.getByRole("searchbox", { name: "Search repositories" });
  await expect(search).toBeFocused();
  await expect(search).toHaveAttribute("aria-keyshortcuts", "/");
  await search.press("/");
  await expect(search).toHaveValue("/");
  await search.fill("nothing-matches-this-name");
  await expect(
    screen.getByText('No repositories match "nothing-matches-this-name".'),
  ).toBeVisible();
  await expect(browser).toHaveURL(/q=nothing-matches-this-name/);
  await browser.reload();
  await screen.getByRole("heading", { name: "Repos", exact: true }).press("/");
  await expect(search).toHaveValue("nothing-matches-this-name");
  await screen.getByRole("button", { name: "Clear the search" }).click();
  await expect(search).toBeFocused();
  await expect(screen.getByRole("row").filter({ hasText: "clean-project" })).toBeVisible();

  await app.open("/repos?q=nothing-matches-this-name");
  await screen.getByRole("button", { name: "Show all repositories" }).click();
  await expect(screen.getByRole("row").filter({ hasText: "clean-project" })).toBeVisible();
  await expect(screen.getByRole("heading", { name: "Repos", exact: true })).toBeFocused();
});

test("[deterministic] out-of-sync filter selects checkouts behind their upstream", async ({
  app,
  screen,
  browser,
}) => {
  await app.open("/repos/grid");

  const outOfSync = await stateFilter(screen, "Out of sync");
  await outOfSync.press("Space");
  await expect(outOfSync).toHaveAttribute("aria-pressed", "true");
  await expect(screen.getByRole("row").filter({ hasText: "filter-project" })).toBeVisible();
  await expect(screen.getByRole("row").filter({ hasText: "clean-project" })).toHaveCount(0);
  await browser.reload();
  await expect(await stateFilter(screen, "Out of sync")).toHaveAttribute("aria-pressed", "true");
});

test("[deterministic] checkout panel deep link and Escape restore grid focus", async ({
  app,
  screen,
  browser,
}) => {
  await openCheckout(app, screen, "dirty-project");
  const url = await browser.url();
  expect(url).toContain("repo=");
  expect(url).toContain("machine=");
  await app.open(`/repos${new URL(url).search}&tab=unknown`);
  await expect(screen.getByRole("tab", { name: "Working trees", selected: true })).toBeVisible();
  await browser.reload();
  await expect(screen.getByRole("button", { name: "Stash", exact: true })).toBeVisible();
  await screen.getByRole("button", { name: "Close", exact: true }).press("Escape");
  await expect(screen.getByRole("button", { name: "Stash", exact: true })).toBeHidden();
  await expect(
    screen
      .getByRole("row")
      .filter({ hasText: "dirty-project" })
      .getByRole("button", { name: /main/ }),
  ).toBeFocused();
});

test("[deterministic] narrow viewport supports navigation and checkout panels", async ({
  app,
  screen,
  browser,
}) => {
  await browser.setViewport({ width: 390, height: 844 });
  await openCheckout(app, screen, "dirty-project");
  const checkout = new URL(await browser.url());
  await expect(screen.getByRole("button", { name: "Stash", exact: true })).toBeVisible();
  await screen.getByRole("button", { name: "Close", exact: true }).click();
  const filters = screen.getByRole("button", { name: /^Filters/ });
  await expect(filters).toBeVisible();
  await app.open(`/repos${checkout.search}&q=clean-project`);
  await screen.getByRole("button", { name: "Close", exact: true }).press("Escape");
  await expect(screen.getByRole("heading", { name: "Repos", exact: true })).toBeFocused();
  await (await mainNavigation(screen)).getByRole("link", { name: /^Fleet/ }).click();
  await screen.getByRole("link", { name: "E2E machine", exact: true }).press("Enter");
  await expect(screen.getByRole("heading", { name: "E2E machine", exact: true })).toBeFocused();
  await expect(screen.getByRole("region", { name: "Performance" })).toBeVisible();
  await screen
    .getByRole("navigation", { name: "Machine", exact: true })
    .getByRole("link", { name: "Settings", exact: true })
    .press("Enter");
  await expect(screen.getByRole("textbox", { name: "Display name" })).toBeVisible();
  await screen.getByRole("link", { name: "All machines" }).press("Enter");
  await expect(screen.getByRole("heading", { name: "Fleet", exact: true })).toBeFocused();
  await screen.getByRole("link", { name: "Add machine" }).press("Enter");
  await expect(screen.getByRole("heading", { name: "Add a machine", exact: true })).toBeFocused();
  await expect(screen.getByRole("button", { name: "Create pairing code" })).toBeVisible();
  await openPage(screen, "Repos");
  await expect(filters).toBeVisible();
  await expect(screen.getByRole("heading", { name: "Repos", exact: true })).toBeFocused();
  await openSettingsStart(screen);
  await expect(screen.getByRole("heading", { name: "FleetFrog", exact: true })).toBeFocused();
  await expect(screen.getByText("PostgreSQL", { exact: true })).toBeVisible();
  const settings = screen.getByRole("navigation", { name: "Settings", exact: true });
  const cleanup = settings.getByRole("link", { name: "Cleanup", exact: true });
  await expect(cleanup).toBeHidden();
  const allSettings = settings.getByRole("button", { name: "All settings", exact: true });

  const heading = screen.getByRole("heading", { name: "Cleanup", exact: true });

  for (const focused of [heading, allSettings]) {
    await allSettings.click();
    await cleanup.press("Enter");
    await expect(heading).toBeVisible();
    await expect(cleanup).toBeHidden();
    await expect(focused).toBeFocused();
  }
});

test("[deterministic] tabbing to a control under the header scrolls it into view", async ({
  app,
  screen,
  browser,
}) => {
  await browser.setViewport({ width: 1440, height: 200 });
  await app.open("/fleet");
  const memory = screen.getByRole("button", { name: "Sort by Memory", exact: true });
  await expect(memory).toBeVisible();

  const covered = () =>
    browser.evaluate<boolean>(`(() => {
      const control = document.querySelector('[aria-label="Sort by Memory"]');
      const header = document.querySelector("header");
      return control.getBoundingClientRect().top < header.getBoundingClientRect().bottom;
    })()`);

  await browser.evaluate(`(() => {
    document.querySelector('[aria-label="Sort by CPU"]').focus({ preventScroll: true });
    const { top } = document.querySelector('[aria-label="Sort by Memory"]').getBoundingClientRect();
    scrollTo(0, scrollY + top - 10);
  })()`);
  expect(await covered()).toBe(true);

  await browser.keyboard.press("Tab");
  await expect(memory).toBeFocused();
  await expect.poll(covered).toBe(false);
});

test("[deterministic] repository panel shows checkouts and machine menus", async ({
  app,
  screen,
}) => {
  await app.open("/repos/grid");
  await screen.getByRole("button", { name: "dirty-project", exact: true }).click();
  await expect(screen.getByRole("complementary")).toContainText("E2E machine");
  await screen.getByRole("button", { name: "Close", exact: true }).click();
  await screen
    .getByRole("columnheader")
    .filter({ hasText: "E2E machine" })
    .getByRole("button")
    .click();
  await expect(screen.getByRole("button", { name: "Rescan now", exact: true })).toBeVisible();
  await expect(screen.getByRole("link", { name: "Machine settings", exact: true })).toBeVisible();
});

test("[deterministic] container detail returns focus to the matching service", async ({
  browser,
  screen,
}) => {
  const demo = await startDemoHub({ signal: AbortSignal.timeout(110_000) });

  try {
    await browser.goto(demo.url + "/containers");
    const search = screen.getByRole("searchbox", { name: "Search containers" });
    await screen.getByRole("button", { name: "Search containers" }).press("/");
    await expect(search).toBeFocused();
    await search.fill("media-db");
    const service = screen.getByRole("link", { name: /^media-db-1/ }).first();
    await service.press("Enter");

    const back = screen
      .getByRole("complementary")
      .getByRole("link", { name: "Containers", exact: true });

    await expect(back).toBeFocused();
    await expect(screen.getByRole("link", { name: "media_data", exact: true })).toBeVisible();
    await screen.getByRole("button", { name: "Stop", exact: true }).press("Enter");
    await expect(screen.getByRole("button", { name: "Start", exact: true })).toBeFocused();
    await screen.getByRole("link", { name: "Logs", exact: true }).click();
    await expect(screen.getByText(/^Stopped · /)).toBeVisible();
    const earlier = screen.getByRole("button", { name: "Load earlier lines" });
    await expect(earlier).toBeVisible();
    await screen.getByRole("searchbox", { name: "Find in logs" }).fill("retrying");
    await screen.getByRole("button", { name: "Jump to latest" }).click();
    await expect(screen.getByText(/^Stopped · /)).toBeVisible();
    await expect(earlier).toBeVisible();
    await screen.getByRole("button", { name: "Start", exact: true }).click();
    await expect(screen.getByRole("button", { name: "Stop", exact: true })).toBeVisible();
    await expect(screen.getByText(/^Live · /)).toBeVisible();
    const output = screen.getByRole("region", { name: "Log output" });
    await expect(output).toContainText("Retrying connection");
    await expect(screen.getByRole("button", { name: "Jump to latest" })).toHaveCount(0);
    const find = screen.getByRole("searchbox", { name: "Find in logs" });
    await find.fill("retrying");
    await find.press("Enter");
    await expect(screen.getByText(/^2 of /)).toBeVisible();
    await find.press("Shift+Enter");
    await expect(screen.getByText(/^1 of /)).toBeVisible();
    await screen.getByRole("button", { name: "Jump to latest" }).click();
    await expect(find).toHaveValue("");
    await screen.getByRole("link", { name: "Full width" }).click();
    await expect(screen.getByRole("link", { name: "Show in panel" })).toBeVisible();
    await screen.getByRole("link", { name: "Details", exact: true }).click();
    await back.press("Enter");
    await expect(service).toBeFocused();
    await expect(search).toHaveValue("media-db");
    await screen.getByRole("button", { name: "Actions for media on nas" }).press("Enter");
    await screen.getByRole("button", { name: "Restart 5 containers" }).click();
    const preview = await actionConfirmation(screen, /^Restart media\?/);
    await expect(preview.getByText("media-web-1")).toBeVisible();
    await expect(preview.getByText("media-mail-1")).toHaveCount(0);
    await preview.getByRole("button", { name: "Cancel" }).press("Enter");
    const trigger = screen.getByRole("button", { name: "Actions for media on nas" });
    await expect(trigger).toBeFocused();
    await trigger.press("Enter");
    await screen.getByRole("button", { name: "Restart 5 containers" }).click();
    const restart = await actionConfirmation(screen, /^Restart media\?/);
    await restart.getByRole("button", { name: "Restart 5 containers" }).click();
    await expect(screen.getByText(/Restarted media-api-1/)).toBeVisible();
    await search.fill("");
    await search.press("Escape");
    await screen.getByRole("button", { name: "Filters", exact: true }).click();
    await screen.getByRole("button", { name: "Problems only" }).click();
    const lilypad = screen.getByRole("button", { name: /^Actions for lilypad on / });
    await lilypad.click();
    await screen.getByRole("button", { name: "Stop 5 containers" }).click();
    const stop = await actionConfirmation(screen, /^Stop lilypad\?/);
    await stop.getByRole("button", { name: "Stop 5 containers" }).click();
    await expect(lilypad).toHaveCount(0);
    const stopped = screen.getByText(/Stopped lilypad-api-1/);
    await expect(stopped).toBeVisible();
    await screen.getByRole("button", { name: "Dismiss result" }).click();
    await expect(stopped).toHaveCount(0);

    const summary = screen.getByRole("link", { name: "Summary", exact: true });

    if (await summary.isVisible()) {
      await summary.click();
    }

    await expect(screen.getByText("Docker offline")).toBeVisible();

    const enable = screen.getByRole("button", {
      name: "Turn on “Show containers” on dns-backup",
    });

    await expect(enable).toBeHidden();
    await screen.getByText("Add a machine", { exact: true }).click();
    await expect(enable).toBeVisible();
    await expect(screen.getByRole("button", { name: "Copy command" })).toBeHidden();
    await enable.click();
    await expect(enable).toBeHidden();

    await screen.getByRole("link", { name: /Mac Studio.*containers/ }).press("Enter");
    const cleanup = screen.getByRole("button", { name: "Clean up", exact: true });
    await cleanup.press("Enter");
    const confirmation = screen.getByRole("dialog");
    await expect(confirmation.getByRole("heading", { name: "Clean up Docker" })).toBeFocused();
    await expect(
      confirmation.getByRole("checkbox", { name: /Stopped containers on Mac Studio/ }),
    ).not.toBeChecked();
    await expect(
      confirmation.getByRole("checkbox", { name: /Unused volumes on Mac Studio/ }),
    ).not.toBeChecked();
    await confirmation.getByRole("button", { name: /Unused images on Mac Studio details/ }).click();
    await expect(
      confirmation.getByRole("checkbox", { name: /lilypad.*Built here/ }),
    ).not.toBeChecked();
    await confirmation.getByRole("button", { name: "Clear selection" }).click();
    await expect(confirmation.getByRole("button", { name: "Delete" })).toHaveAttribute(
      "disabled",
      "",
    );
    await confirmation
      .getByRole("button", { name: "Unused networks on Mac Studio details" })
      .click();
    await confirmation.getByRole("checkbox", { name: /lilypad_staging/ }).check();
    await confirmation
      .getByRole("button", { name: "Unused volumes on Mac Studio details, 2.5 GB" })
      .click();
    const volume = confirmation.getByRole("checkbox", { name: /lilypad_db_backup/ });
    await volume.check();
    await expect(confirmation.getByText("Permanently erases all data in 1 volume.")).toBeVisible();
    await confirmation.getByRole("button", { name: "Delete 2 items" }).click();
    await expect(confirmation.getByText("Deleted 2 items.")).toBeVisible();
    await expect(confirmation.getByText("lilypad_db_backup")).toBeVisible();
    await expect(confirmation.getByText("lilypad_staging")).toBeVisible();
    await confirmation.getByRole("button", { name: "Done" }).press("Enter");
    await expect(cleanup).toBeFocused();
  } finally {
    await demo.close();
  }
});

test("[deterministic] all dashboard sections load through their route", async ({ app, screen }) => {
  for (const [route, heading] of [
    ["/activity", "Audit log"],
    ["/settings/audit-log", "Audit log"],
    ["/activity/running", "Audit log"],
    ["/cleanup", "Trash"],
    ["/trash", "Trash"],
    ["/repos/archive", "Archive"],
    ["/repos/trash", "Trash"],
    ["/settings", "FleetFrog"],
    ["/", "Fleet"],
    ["/repos", "Repos"],
    ["/fleet", "Fleet"],
    ["/containers", "Containers"],
    ["/settings/scanning", "Scanning"],
    ["/account", "Appearance"],
  ] as const) {
    await app.open(route);
    await expect(screen.getByRole("heading", { name: heading, exact: true }).first()).toBeVisible();
  }
});

test("[deterministic] leaving a page saves none of its data in browser history", async ({
  app,
  screen,
  browser,
}) => {
  const historyState = () => browser.evaluate<string>("() => JSON.stringify(history.state)");
  const pagesWithSavedData: string[] = [];

  for (const route of ["/settings/cleanup", "/repos/archive", "/account"]) {
    await app.open(route);
    await expect(browser.locator('header[data-hub-status="Live"]')).toBeVisible();
    const stateBeforeLeaving = await historyState();
    await (await mainNavigation(screen)).getByRole("link", { name: /^Repos/ }).click();
    await expect(screen.getByRole("heading", { name: "Repos", exact: true })).toBeVisible();
    await browser.back();
    expect(new URL(await browser.url()).pathname).toBe(route);

    if ((await historyState()) !== stateBeforeLeaving) {
      pagesWithSavedData.push(route);
    }
  }

  expect(pagesWithSavedData).toEqual([]);
});

const incompatibleFleet = `
    globalThis.WebSocket = class extends WebSocket {
      constructor(url) {
        super(url);
        globalThis.attempts++;
        this.addEventListener("message", (event) => {
          if (event.data.includes('"hubVersion"')) {
            const data = event.data.replaceAll('"hubVersion"', '"renamed"');

            event.stopImmediatePropagation();
            this.dispatchEvent(new MessageEvent("message", { data }));
          }
        });
      }
    };
`;

test("[deterministic] a page left open through a hub update waits to be reloaded", async ({
  app,
  screen,
  browser,
}) => {
  await browser.addInitScript(`
    globalThis.attempts = 0;
    const request = globalThis.fetch;

    globalThis.fetch = (...arguments_) => {
      attempts += new Request(...arguments_).url.endsWith("/auth/session") ? 1 : 0;

      return request(...arguments_);
    };
    ${incompatibleFleet}
  `);
  await browser.clock.install();
  await app.open("/repos");

  const notice = screen.getByRole("dialog", { name: "FleetFrog was updated" });

  await expect(notice).toContainText("Reload the page to keep using it.");
  await expect(notice.getByRole("button", { name: "Reload" })).toBeVisible();
  await expect(screen.getByRole("button", { name: "Out of date, Alerts" })).toBeVisible();
  await expect(screen.getByText("Reload to open this page.")).toBeVisible();

  const attempts = await browser.evaluate<number>("() => attempts");

  await browser.clock.runFor(10_000);
  expect(await browser.evaluate<number>("() => attempts")).toBe(attempts);
});

test("[deterministic] an incompatible dashboard reloads at the same place when the hub serves a new version", async ({
  app,
  screen,
  browser,
}) => {
  await browser.addInitScript(`
    if (performance.getEntriesByType("navigation")[0]?.type !== "reload") {
      globalThis.attempts = 0;
      globalThis.WebSocket = class extends WebSocket {
        constructor(url) {
          super(url);
          globalThis.hubSocket = this;
        }
      };
      const request = globalThis.fetch;

      globalThis.fetch = (...args) =>
        new Request(...args).url === location.origin + "/"
          ? Promise.resolve(new Response('<script type="module" src="/new.js"></script>'))
          : request(...args);
    }
  `);
  await browser.setViewport({ width: 390, height: 320 });
  await app.open("/fleet");
  await expect(screen.getByRole("link", { name: "E2E clone machine" })).toBeVisible();
  const pageTop = () => browser.evaluate<number>("() => Math.round(scrollY)");
  await browser.evaluate("() => scrollTo(0, 150)");
  const position = await pageTop();
  expect(position).toBeGreaterThan(0);
  await browser.evaluate(`(() => {
    ${incompatibleFleet}
    hubSocket.close();
  })()`);
  await expect
    .poll(() =>
      browser.evaluate<string>('() => performance.getEntriesByType("navigation")[0].type'),
    )
    .toBe("reload");
  await expect.poll(pageTop).toBe(position);
});

test("[deterministic] Containers remembers Summary separately from Grid across all resource tabs", async ({
  browser,
  screen,
}) => {
  const hub = await startDemoHub({ signal: AbortSignal.timeout(75000) });

  try {
    await browser.setViewport({ width: 1280, height: 680 });
    await browser.goto(hub.url + "/containers");
    const toggle = screen.getByRole("button", { name: "Summary", exact: true });
    const summary = screen.getByRole("heading", { name: "Summary", exact: true });
    const tabs = screen.getByRole("navigation", { name: "Docker resources" });
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expect(summary).toBeVisible();
    const service = screen.getByRole("link", { name: /^lilypad-api-1/ }).first();
    const initial = (await service.boundingBox())?.width ?? 0;
    expect(initial).toBeGreaterThan(0);
    await toggle.click();
    await expect(summary).toBeHidden();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect((await service.boundingBox())?.width ?? 0).toBeGreaterThan(initial);
    await service.click();

    const back = screen
      .getByRole("complementary")
      .getByRole("link", { name: "Containers", exact: true });

    await expect(back).toBeFocused();
    await back.click();
    await expect(summary).toBeHidden();
    await browser.reload();

    for (const name of ["Images", "Volumes", "Networks", "Containers"]) {
      await tabs.getByRole("link", { name }).click();
      await expect(toggle).toHaveAttribute("aria-expanded", "false");
      await expect(summary).toBeHidden();
    }

    await browser.goto(hub.url + "/repos/grid");
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await browser.goto(hub.url + "/containers");
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await browser.setViewport({ width: 390, height: 844 });
    await screen.getByRole("link", { name: "Summary", exact: true }).click();
    await expect(summary).toBeVisible();
    await screen.getByRole("link", { name: "Close summary" }).click();
    await browser.setViewport({ width: 1440, height: 789 });
    await toggle.click();
    await expect(summary).toBeVisible();
    await service.click();
    await back.click();
    await expect(summary).toBeVisible();
  } finally {
    await hub.close();
  }
});

test("[deterministic] project tabs give the search shortcut to the current list", async ({
  browser,
  screen,
}) => {
  const hub = await startDemoHub({ signal: AbortSignal.timeout(60000) });

  try {
    await browser.goto(hub.url + "/projects");
    await screen.getByRole("main").getByRole("link", { name: "Lilypad" }).first().click();
    const tabs = screen.getByRole("navigation", { name: "Project", exact: true });

    for (const [tab, label] of [
      [/^Library 7$/, "Search the Library"],
      [/^Sessions$/, "Search sessions"],
      [/^Repos 4$/, "Search repositories"],
    ] as const) {
      await tabs.getByRole("link", { name: tab }).click();
      const open = screen.getByRole("button", { name: label, exact: true });
      await expect(open).toBeVisible();
      await browser.keyboard.press("/");
      const input = screen.getByRole("searchbox", { name: label, exact: true });
      await expect(input).toBeFocused();
      await input.fill("api");
      await input.press("Escape");
      await expect(input).toHaveValue("");
      await input.press("Escape");
      await expect(open).toBeFocused();
      await open.click();
      await expect(input).toBeFocused();
      await browser.keyboard.press("Tab");
      await expect(input).toBeHidden();
    }

    await tabs.getByRole("link", { name: "Overview" }).click();
    await expect(screen.getByRole("button", { name: "Search repositories" })).toBeHidden();
    await browser.keyboard.press("/");
    await expect(screen.getByRole("searchbox", { name: "Search projects" })).toBeFocused();
  } finally {
    await hub.close();
  }
});
