import { expect } from "e2e";

import { openPage } from "./testFleet.ts";
import { button, createProject, testOwner } from "./testOwner.ts";

import type { Browser } from "@e2e-dev/web";
import type { Screen } from "e2e";

import type { OwnerFleet } from "../../tools/e2e/environment.ts";

const servesNewVersionWhenAsked = `
  const request = globalThis.fetch;

  globalThis.fetch = (...args) =>
    globalThis.servesNewVersion && new Request(...args).url === location.origin + "/"
      ? Promise.resolve(new Response('<script type="module" src="/new.js"></script>'))
      : request(...args);
`;

interface Dashboard {
  readonly fleet: OwnerFleet;
  readonly browser: Browser;
  readonly screen: Screen;
}

async function updateHub({ fleet, browser, screen }: Dashboard) {
  const update = screen.getByRole("dialog", { name: "FleetFrog is restarting" });

  await browser.evaluate("() => void (globalThis.servesNewVersion = true)");
  await fleet.stopHub();
  await expect(update).toBeVisible({ timeout: 15_000 });
  await fleet.startHub();
  await expect(update).toBeHidden({ timeout: 15_000 });
}

const runsOldVersion = (browser: Browser) =>
  browser.evaluate<boolean>("() => globalThis.servesNewVersion === true");

testOwner(
  "[deterministic] a page left open through an update opens the new version at the same place",
  async ({ fleet, browser, screen }) => {
    await browser.addInitScript(servesNewVersionWhenAsked);
    await browser.setViewport({ width: 390, height: 320 });

    const pageTop = () => browser.evaluate<number>("() => Math.round(scrollY)");

    await browser.goto(`${fleet.url}/fleet`);
    await expect(screen.getByRole("link", { name: "E2E clone machine" })).toBeVisible();
    await browser.evaluate("() => scrollTo(0, 60)");
    const position = await pageTop();
    expect(position).toBeGreaterThan(0);
    await updateHub({ fleet, browser, screen });
    await expect.poll(() => runsOldVersion(browser)).toBe(false);
    await expect.poll(pageTop).toBe(position);
    expect(await browser.evaluate<string>("() => location.pathname")).toBe("/fleet");

    const grid = `document.querySelector("table").closest("[data-keeps-place]")`;

    const gridPlace = () =>
      browser.evaluate<{ left: number; top: number }>(`(() => {
        const { scrollLeft, scrollTop } = ${grid};

        return { left: Math.round(scrollLeft), top: Math.round(scrollTop) };
      })()`);

    await browser.goto(`${fleet.url}/repos/grid?sessions=true`);
    await expect(screen.getByRole("row").filter({ hasText: "clean-project" })).toBeVisible();
    await browser.evaluate(`${grid}.scrollTo(60, 20)`);
    const place = await gridPlace();
    expect(place.left).toBeGreaterThan(0);
    expect(place.top).toBeGreaterThan(0);
    await updateHub({ fleet, browser, screen });
    await expect.poll(() => runsOldVersion(browser)).toBe(false);
    await expect.poll(gridPlace).toEqual(place);
  },
);

testOwner(
  "[deterministic] an update leaves a page alone while someone is linking repos or adding a machine",
  async ({ fleet, browser, screen }) => {
    await browser.addInitScript(servesNewVersionWhenAsked);
    await browser.goto(`${fleet.url}/projects`);
    await createProject(screen, "Orchard");
    await button(screen, "Link repos").click();

    const repo = screen.getByRole("checkbox", { name: /^clean-project / });

    await repo.check();
    await updateHub({ fleet, browser, screen });
    await expect(repo).toBeChecked();
    expect(await runsOldVersion(browser)).toBe(true);

    await browser.goto(`${fleet.url}/fleet/pair`);

    const keepLocal = screen.getByRole("radio", { name: "No", exact: true });

    await keepLocal.check();
    await expect(keepLocal).toBeChecked();
    await updateHub({ fleet, browser, screen });
    await expect(keepLocal).toBeChecked();
    expect(await runsOldVersion(browser)).toBe(true);
  },
);

testOwner(
  "[deterministic] a page that couldn't load during a restart loads when the hub is back",
  async ({ fleet, screen }) => {
    await expect(screen.getByRole("link", { name: "E2E clone machine" })).toBeVisible();
    await fleet.stopHub();
    await openPage(screen, "Usage");
    await expect(screen.getByText("Unable to load this page.")).toBeVisible();
    await fleet.startHub();
    await expect(screen.getByRole("heading", { name: "Usage", level: 1 })).toBeVisible({
      timeout: 15_000,
    });
  },
);

testOwner(
  "[deterministic] an update leaves a search alone when the address can't bring it back",
  async ({ fleet, browser, screen }) => {
    await browser.addInitScript(servesNewVersionWhenAsked);
    await browser.goto(`${fleet.url}/sessions?period=today`);

    const search = screen.getByRole("searchbox", { name: "Search sessions" });

    await button(screen, "Search sessions").click();
    await search.fill("today");
    await updateHub({ fleet, browser, screen });
    await expect(search).toHaveValue("today");
    expect(await runsOldVersion(browser)).toBe(true);
  },
);
