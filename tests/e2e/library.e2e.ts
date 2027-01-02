import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { ZipBuffer } from "node:zlib";

import { expect } from "e2e";
import { Predicate } from "effect";
import { chromium } from "playwright";

import {
  numbered,
  paragraph,
  run,
  styled,
  wordOf,
} from "../../apps/web/src/features/library/preview/office/wordSamples.ts";
import {
  rowsOf,
  workbookOf,
} from "../../apps/web/src/features/library/preview/office/workbookSamples.ts";
import { startChatHost } from "../../tools/e2e/chatHost.ts";
import { owner } from "../../tools/e2e/environment.ts";
import { fleetDirectory, fleetReportDirectory } from "../../tools/e2e/fleetDirectory.ts";
import { openPage } from "./testFleet.ts";
import { button, chooseLayout, createProject, link, testOwner } from "./testOwner.ts";

import type { Browser } from "@e2e-dev/web";
import type { Screen } from "e2e";

const pdf = `%PDF-1.4
1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj
2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj
3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj
4 0 obj<</Length 44>>stream
BT /F1 18 Tf 20 100 Td (Pump manual) Tj ET

endstream endobj
5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj
trailer<</Root 1 0 R>>
%%EOF`;

const stl = `solid lid
facet normal 0 0 1
outer loop
vertex 0 0 0
vertex 30 0 0
vertex 0 20 0
endloop
endfacet
endsolid lid`;

async function addItem(
  {
    fleet,
    browser,
    screen,
  }: { fleet: { url: string; directory: string }; browser: Browser; screen: Screen },
  title: string,
  contents: Readonly<Record<string, string | Uint8Array>>,
  location?: string,
) {
  const files = Object.entries(contents).map(([name, content]) => {
    const file = path.join(fleet.directory, name);
    writeFileSync(file, content);

    return file;
  });

  await browser.goto(`${fleet.url}/library`);
  await button(screen, "Add").click();
  await screen.getByRole("button", { name: "Upload files" }).click();
  const dialog = screen.getByRole("dialog", { name: "Upload files" });
  await dialog.getByLabel("Choose files").setInputFiles(files);

  if (files.length > 1) {
    await dialog.getByRole("switch", { name: "Keep together in a new folder" }).click();
    await dialog.getByRole("combobox", { name: "Opens to" }).selectOption({ index: 1 });
  }

  await dialog
    .getByRole("textbox", { name: files.length > 1 ? "Folder name" : "Name" })
    .fill(title);

  if (location !== undefined) {
    await dialog.getByRole("combobox", { name: "Location" }).selectOption({ label: location });
  }

  await dialog.getByRole("button", { name: "Upload files", exact: true }).click();
  await expect(screen.getByRole("heading", { name: title })).toBeVisible();
}

async function itemIdFromAddress(browser: Browser) {
  return /\/library\/([\da-f-]+)/u.exec(await browser.url())?.[1] ?? "";
}

testOwner(
  "[deterministic] typing from a folder preview keeps the first character when the listing opens",
  async ({ fleet, browser, screen }) => {
    await addItem({ fleet, browser, screen }, "Tides", {
      "times.md": "High tide",
      "chart.md": "Tide levels",
    });
    const search = screen.getByRole("searchbox", { name: "Search this folder" });
    await button(screen, "Search this folder").click();
    await expect(search).toBeFocused();
    await browser.keyboard.press("t");
    await expect(browser).toHaveURL(/\/library\?directory=/);
    await expect(search).toBeFocused();
    await browser.keyboard.press("i");
    await expect(search).toHaveValue("ti");
    await search.press("Tab");
    await browser.keyboard.press("/");
    await expect(search).toBeFocused();
    await browser.keyboard.press("c");
    await expect(search).toHaveValue("c");
  },
);

testOwner(
  "[deterministic] a folder kept together says it's the latest version and opens its history",
  async ({ fleet, browser, screen }) => {
    await addItem({ fleet, browser, screen }, "Tide tables", {
      "times.md": "High tide",
      "chart.md": "Tide levels",
    });
    const history = screen.getByRole("button", { name: "History" });
    const versions = screen.getByRole("list", { name: "Versions" });

    await expect(screen.getByText("Latest", { exact: true })).toBeVisible();
    await expect(versions).toBeHidden();
    await history.click();
    await expect(versions.getByRole("link", { name: /^Version 1\b/u })).toHaveAttribute(
      "aria-current",
      "page",
    );

    await button(screen, "Add version").click();
    const dialog = screen.getByRole("dialog", { name: "Add version" });
    await expect(dialog).toBeVisible();
    await expect(versions).toBeHidden();
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(history).toBeFocused();

    await button(screen, "Fill the screen").click();
    await expect(button(screen, "Leave full screen")).toBeVisible();
    await history.click();
    await button(screen, "Add version").click();
    await expect(dialog.getByRole("button", { name: "Close" })).toBeFocused();
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(history).toBeFocused();
  },
);

testOwner(
  "[deterministic] the Projects folder has a way back in lists and grids",
  async ({ fleet, browser, screen }) => {
    await browser.goto(`${fleet.url}/library?browse=projects`);
    const crumbs = screen.getByRole("navigation", { name: "Folder path" });
    const tabs = screen.getByRole("navigation", { name: "Library", exact: true });

    await expect(tabs.getByRole("link", { name: "Folders" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    await browser.keyboard.press("/");
    await expect(screen.getByRole("searchbox", { name: "Search the Library" })).toBeFocused();
    await expect(crumbs.getByRole("heading", { name: "Projects" })).toBeVisible();
    await browser.keyboard.press("Escape");
    await expect(button(screen, "Search the Library")).toBeFocused();

    for (const layout of ["Small grid", "Compact"]) {
      await chooseLayout(screen, layout);
      await expect(crumbs.getByRole("link", { name: "Folders", exact: true })).toBeVisible();
      await expect(crumbs.getByRole("heading", { name: "Projects" })).toBeVisible();
      await link(screen, "Back to folders").click();
      await expect(browser).toHaveURL(/browse=folders$/);
      await browser.goto(`${fleet.url}/library?browse=projects`);
    }
  },
);

testOwner(
  "[deterministic] all Library columns leave room for names and stay aligned",
  async ({ fleet, browser, screen }) => {
    const folders = ["Field work", "Surveys", "March"];

    for (const [level, name] of folders.entries()) {
      await browser.goto(`${fleet.url}/library?browse=folders`);

      if (level === 0) {
        await button(screen, "Add").click();
        await button(screen, "New folder").click();
      } else {
        for (const parent of folders.slice(0, level - 1)) {
          await button(screen, parent).click();
        }

        await button(screen, `Actions for ${folders[level - 1]}`).click();
        await screen.getByRole("menuitem", { name: "New folder" }).click();
      }

      const dialog = screen.getByRole("dialog");
      await dialog.getByRole("textbox", { name: "Name", exact: true }).fill(name);
      await dialog.getByRole("button", { name: "Create folder" }).click();
      await expect(dialog).toBeHidden();
    }

    const title = "Harbour measurements";
    await addItem(
      { fleet, browser, screen },
      title,
      { "measurements.md": "High tide at 4 pm." },
      folders.join(" / "),
    );
    const item = await itemIdFromAddress(browser);
    const missing: string[] = [];

    await browser.setViewport({ width: 600, height: 800 });
    await browser.goto(`${fleet.url}/library`);

    for (const layout of ["Regular", "Compact"]) {
      await chooseLayout(screen, layout);
      await expect(link(screen, title)).toBeVisible();

      for (const width of [600, 760, 900, 1120]) {
        await browser.setViewport({ width, height: 800 });

        const shown = await browser.evaluate<{
          date: number;
          location: number;
          activity: number;
        }>(`(() => {
          const row = document.querySelector('[data-entry="${item}"]');
          const visible = (element) => element.getBoundingClientRect().width > 0;
          const text = Array.from(row.querySelectorAll("span"))
            .filter((element) => !element.querySelector("span") && visible(element))
            .map((element) => element.textContent.trim());

          return {
            date: Array.from(row.querySelectorAll("time")).filter(visible).length,
            location: text.filter((label) => label === ${JSON.stringify(folders.join(" / "))}).length,
            activity: text.filter((label) => label === "Opened" || label.startsWith("Saved by ")).length,
          };
        })()`);

        if (
          shown.date !== 1 ||
          (layout === "Regular" && (shown.location !== 1 || shown.activity !== 1))
        ) {
          missing.push(`${layout} at ${width}px: ${JSON.stringify(shown)}`);
        }
      }

      await browser.setViewport({ width: 600, height: 800 });
    }

    assert.deepEqual(missing, []);

    for (const tree of [false, true]) {
      await browser.setViewport({ width: 1680, height: 800 });
      await browser.goto(tree ? `${fleet.url}/library?browse=folders` : `${fleet.url}/library`);
      await chooseLayout(screen, "Compact");
      await button(screen, "View options").click();
      const dialog = screen.getByRole("dialog", { name: "View options" });
      const details = dialog.getByRole("switch", { name: "More details" });

      if ((await details.isVisible()) && (await details.getAttribute("aria-checked")) === "false") {
        await details.click();
      }

      const show = dialog.getByRole("button", { name: "Show all", exact: true });

      if (await show.isVisible()) {
        await show.click();
      }

      await button(screen, "Apply").click();

      if (tree) {
        for (const folder of folders) {
          const control = button(screen, folder);

          if ((await control.getAttribute("aria-expanded")) !== "true") {
            await control.click();
          }
        }
      }

      await expect(link(screen, title)).toBeVisible();

      assert.equal(
        await browser.evaluate(
          `document.querySelector('[data-entry="${item}"] a > span:first-child > svg')?.getAttribute("viewBox")`,
        ),
        "0 0 24 24",
      );

      for (const width of [1120, 920, 1680]) {
        await browser.setViewport({ width, height: 800 });

        const measured = await browser.evaluate<{
          nameWidth: number;
          header: readonly number[];
          row: readonly number[];
        }>(`(() => {
            const row = document.querySelector('[data-entry="${item}"]');
            const nameCell = row.querySelector("a").children[1];
            const heading = row.closest("section").querySelector("h2").parentElement;
            const positions = (cells) =>
              Array.from(cells, (cell) => cell.getBoundingClientRect())
                .filter(({ width }) => width > 1)
                .map(({ left }) => left);

            return {
              nameWidth: nameCell.getBoundingClientRect().width,
              header: positions(heading.children).slice(1),
              row: positions(row.querySelector('[id^="about-"]').children),
            };
          })()`);

        assert(
          measured.nameWidth >= 192,
          `${tree ? "Folders" : "Recent"} at ${width}px: ${measured.nameWidth}px for the name`,
        );
        assert.equal(measured.row.length, measured.header.length);

        if (width >= 1120) {
          assert(measured.row.length > 0);
        }

        assert(
          measured.row.every(
            (left, index) => Math.abs(left - (measured.header[index] ?? Infinity)) < 1,
          ),
        );

        if (width === 1680) {
          assert.equal(measured.row.length, 7);
        }
      }

      await browser.setViewport({ width: 1120, height: 800 });
      await button(screen, "View options").click();
      await dialog.getByRole("button", { name: "Hide all", exact: true }).click();
      await dialog.getByRole("checkbox", { name: "Machine", exact: true }).check();
      await button(screen, "Apply").click();
      await expect(screen.getByText("Machine", { exact: true })).toBeVisible();
    }
  },
);

testOwner(
  "[deterministic] an empty folder kept together opens its file list in a new tab",
  async ({ fleet, browser, screen }) => {
    await browser.goto(`${fleet.url}/library?browse=folders`);
    await button(screen, "Add").click();
    await button(screen, "New folder").click();
    const dialog = screen.getByRole("dialog");
    await dialog.getByRole("textbox", { name: "Name", exact: true }).fill("Tide logs");
    await dialog.getByRole("switch", { name: "Keep together" }).click();
    await dialog.getByRole("button", { name: "Create folder" }).click();
    await expect(dialog).toBeHidden();

    await button(screen, "Actions for Tide logs").click();
    const open = screen.getByRole("menuitem", { name: "Open in new tab" });
    const address = await open.getAttribute("href");
    assert(address !== null && address.includes("standalone=true"));
    await browser.goto(fleet.url + address);
    await expect(screen.getByRole("heading", { name: "Tide logs" })).toBeVisible();
    await expect(screen.getByText("This folder is empty.")).toBeVisible();
  },
);

testOwner(
  "[deterministic] filters from a Library link can be removed separately or cleared together",
  async ({ fleet, screen, browser }) => {
    const valves = "Engineering/Installation/Specifications/Valves";
    const pumps = "Engineering/Installation/Specifications/Pumps";
    const maintenance = "Maintenance/Installation/Specifications/Valves";

    const search = new URLSearchParams({
      folders: JSON.stringify([valves, pumps, maintenance]),
      machines: JSON.stringify(["cbf13df0-cdf6-409c-8ec9-0b6a876db493"]),
    });

    await browser.goto(`${fleet.url}/library?${search.toString()}`);

    await expect(button(screen, "Filters, 4 active")).toBeVisible();

    const readable = await browser.evaluate<ReadonlyArray<string>>(
      `[...document.querySelectorAll('[aria-label="Active filters"] [title]')]
        .filter(item => item.scrollWidth <= item.clientWidth && item.scrollHeight <= item.clientHeight)
        .map(item => item.textContent)`,
    );

    expect(readable).toContain(valves);
    expect(readable).toContain(pumps);
    expect(readable).toContain(maintenance);

    await button(screen, `Remove filter: ${valves}, folder`).click();
    await expect(button(screen, "Filters, 3 active")).toBeVisible();
    await expect(button(screen, `Remove filter: ${pumps}, folder`)).toBeVisible();
    await expect(button(screen, "Remove filter: Unknown machine, machine")).toBeVisible();
    await expect
      .poll(async () => new URL(await browser.url()).searchParams.get("folders"))
      .toBe(JSON.stringify([pumps, maintenance]));

    await button(screen, "Clear all").click();
    await expect(button(screen, "Filters")).toBeVisible();
    await expect(browser).toHaveURL(/\/library$/);
  },
);

testOwner(
  "[deterministic] a missing page after a version check reloads the requested page",
  async ({ fleet, screen, browser }) => {
    const home = /^https?:\/\/[^/]+\/$/;
    const checked = browser.waitForResponse(home);

    await browser.goto(`${fleet.url}/library`);
    await checked;
    await browser.evaluate(
      `void (document.querySelector('script[type="module"][src]').src = "/previous.js")`,
    );

    let missing = true;
    await browser.route(/\/TrashPage-[^/]+\.js$/, (route) => {
      if (!missing) {
        return route.continue();
      }

      missing = false;

      return route.abort();
    });

    await screen.getByRole("button", { name: /^Account menu/ }).click();
    await link(screen, "Trash").click();
    await expect(screen.getByRole("heading", { name: "Library", exact: true })).toBeVisible();
    await expect(browser).toHaveURL(/\/trash$/);
    expect(
      await browser.evaluate<string>('() => performance.getEntriesByType("navigation")[0].type'),
    ).toBe("reload");
  },
);

testOwner(
  "[deterministic] Library adds a PDF and a 3D model by hand, shows both, and restores a deleted item",
  async ({ fleet, browser, screen }) => {
    await addItem({ fleet, browser, screen }, "Pump notes", { "notes.md": "Check the lid." });
    await addItem({ fleet, browser, screen }, "Pump lid", { "manual.pdf": pdf, "lid.stl": stl });

    await screen.getByRole("button", { name: /^lid\.stl/ }).click();
    await expect(screen.getByRole("img", { name: "Pump lid, 30 × 20 × 0" })).toBeVisible();
    await screen.getByRole("button", { name: /^manual\.pdf/ }).click();
    await expect(screen.getByRole("region", { name: "Page 1 of 1" })).toContainText("Pump manual");

    await button(screen, "More actions").click();
    await button(screen, "Move item to the trash").click();
    await link(screen, "trash").click();
    await expect(screen.getByRole("heading", { name: "Trash", exact: true })).toBeVisible();
    await button(screen, "Actions for Pump lid").click();
    await screen.getByRole("menuitem", { name: "Restore", exact: true }).click();
    await expect(screen.getByText("No deleted items or versions.")).toBeVisible();

    await browser.goto(`${fleet.url}/library`);
    const lid = screen.getByRole("link", { name: /^Pump lid/ });
    await expect(lid).toBeVisible();

    await browser.setViewport({ width: 390, height: 250 });
    await browser.evaluate(`(() => {
      Object.defineProperty(document, "fullscreenEnabled", { value: false });
      scrollTo(0, 100);
      addEventListener("click", () => { window.leftAt = scrollY; }, { capture: true, once: true });
    })()`);
    await lid.click();
    const leftAt = Number(await browser.evaluate("leftAt"));
    assert(leftAt >= 100);
    await button(screen, "Fill the screen").click();
    await expect(link(screen, "Back to the Library")).toBeHidden();
    await expect(screen.getByRole("region", { name: "Preview" })).toBeVisible();
    await button(screen, "Leave full screen").click();
    await expect(link(screen, "Next item")).toBeHidden();
    await expect(link(screen, "Download")).toBeVisible();
    await link(screen, "Recent").click();
    await expect(lid).toBeVisible();
    await browser.evaluate(`(() => {
      scrollTo(0,100);
      addEventListener("click", () => { window.leftAt = scrollY; }, { capture: true, once: true });
    })()`);
    await link(screen, "Pump notes").click();
    const returnTo = Number(await browser.evaluate("leftAt"));
    await link(screen, "Back to the Library").click();
    await expect(lid).toBeVisible();
    await expect.poll(() => browser.evaluate("scrollY")).toBe(returnTo);
  },
);

testOwner(
  "[deterministic] an archived Library item leaves the list, points to its replacement and can be restored",
  async ({ fleet, browser, screen }) => {
    await addItem({ fleet, browser, screen }, "Pump notes", { "notes.md": "Check the lid." });
    await addItem({ fleet, browser, screen }, "Pump plan", { "plan.md": "Lift the lid." });

    await button(screen, "More actions").click();
    await button(screen, "Archive item").click();
    const dialog = screen.getByRole("dialog", { name: "Archive item" });
    const replacement = dialog.getByRole("combobox", { name: "Replaced by (optional)" });
    await replacement.fill("notes");
    await dialog.getByRole("option", { name: /^Pump notes/ }).click();
    await expect(replacement).toHaveValue("Pump notes.md");
    await dialog.getByRole("textbox", { name: "Reason (optional)" }).fill("The lid lifts off.");
    await dialog.getByRole("button", { name: "Archive item", exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect(screen.getByText("The lid lifts off.")).toBeVisible();

    await browser.goto(`${fleet.url}/library`);
    await expect(screen.getByRole("link", { name: /^Pump notes/ })).toBeVisible();
    await expect(screen.getByRole("link", { name: /^Pump plan/ })).toBeHidden();
    await browser.setViewport({ width: 880, height: 800 });
    await chooseLayout(screen, "Regular");
    await button(screen, "Search the Library").click();
    await screen.getByRole("searchbox").fill("lid");
    await expect(screen.getByText(/· Check the lid\./)).toBeVisible();
    await button(screen, "Show 1 archived item").click();
    await screen.getByRole("link", { name: /^Pump plan/ }).click();
    await link(screen, "Pump notes.md").click();
    await expect(screen.getByRole("heading", { name: "Pump notes" })).toBeVisible();

    await browser.back();
    await button(screen, "Restore").click();
    await button(screen, "More actions").click();
    await expect(button(screen, "Archive item")).toBeVisible();
    await browser.goto(`${fleet.url}/library`);
    await expect(screen.getByRole("link", { name: /^Pump plan/ })).toBeVisible();
  },
);

testOwner(
  "[deterministic] a Library item dragged to another project moves there, and trashing one from its menu takes keyboard focus to the next",
  async ({ fleet, browser, screen }) => {
    for (const name of ["Garden", "Orchard"]) {
      await browser.goto(`${fleet.url}/projects`);
      await createProject(screen, name);
    }

    await addItem({ fleet, browser, screen }, "Pump notes", { "notes.md": "Check." }, "Orchard");
    await addItem({ fleet, browser, screen }, "Pump plan", { "plan.md": "Lift." }, "Garden");
    await browser.goto(`${fleet.url}/library`);

    await chooseLayout(screen, "Regular");
    await link(screen, "Folders").click();
    const garden = button(screen, "Garden");
    const orchard = button(screen, "Orchard");
    await garden.click();
    await orchard.click();
    const plan = link(screen, "Pump plan");
    await plan.dragTo(orchard);
    await expect(button(screen, "Move back")).toBeVisible();
    await expect(garden).toBeHidden();
    await expect(plan).toBeVisible();
    await button(screen, "Move back").click();
    const moveBack = screen.getByRole("dialog", { name: "Edit file" });
    await expect(
      browser.locator('[role="dialog"] select[name="location"] option:checked'),
    ).toHaveText("Garden");
    await moveBack.getByRole("button", { name: "Cancel" }).click();
    await expect(garden).toBeHidden();
    await button(screen, "Move back").click();
    await moveBack.getByRole("button", { name: "Move", exact: true }).click();
    await expect(button(screen, "Move back")).toBeHidden();
    await expect(garden).toBeVisible();
    await button(screen, "Actions for Pump plan").click();
    await screen.getByRole("menuitem", { name: "Edit", exact: true }).click();
    const edit = screen.getByRole("dialog", { name: "Edit file" });
    await edit.getByRole("combobox", { name: "Location" }).selectOption({ label: "Orchard" });
    const refresh = Promise.withResolvers<void>();
    const reading = Promise.withResolvers<void>();
    await browser.route(/\/client\/$/, async (route) => {
      if (route.request.postData?.includes('"tag":"LibraryFolder"')) {
        reading.resolve();
        await refresh.promise;
      }

      await route.continue();
    });
    await edit.getByRole("button", { name: "Save", exact: true }).click();

    try {
      await reading.promise;
      await expect(edit).toBeHidden();

      const first = await browser.evaluate<string>(`() => {
        const folder = document.querySelector('a[aria-label^="Pump notes"]').closest("ul");
        return folder.querySelector("a").getAttribute("aria-label");
      }`);

      assert.match(first, /^Pump notes/);
    } finally {
      refresh.resolve();
      await browser.unroute(/\/client\/$/);
    }

    await expect(garden).toBeHidden();
    const items = screen.getByRole("link", { name: /^Pump / });
    await expect(items).toHaveCount(2);
    const next = await items.nth(1).getAttribute("href");
    await items.first().press("Shift+F10");
    await screen.getByRole("menuitem", { name: "Move to Trash" }).click();
    await expect(items).toHaveCount(1);
    await expect(items.first()).toHaveAttribute("href", String(next));
    await expect(items.first()).toBeFocused();
  },
);

testOwner(
  "[deterministic] Library folders stay put while one is dragged, and one edit can ungroup and move it",
  async ({ fleet, browser, screen }) => {
    await browser.goto(`${fleet.url}/projects`);
    await createProject(screen, "Orchard");
    const dialog = screen.getByRole("dialog");

    for (const name of ["Cuttings", "Diagrams", "Field plans"]) {
      await browser.goto(`${fleet.url}/library?browse=folders`);
      await button(screen, "Add").click();
      await button(screen, "New folder").click();
      await dialog.getByRole("textbox", { name: "Name", exact: true }).fill(name);

      if (name !== "Cuttings") {
        await dialog.getByRole("switch", { name: "Keep together" }).click();
      }

      await dialog.getByRole("button", { name: "Create folder" }).click();
      await expect(dialog).toBeHidden();
    }

    await chooseLayout(screen, "Regular");

    const middleOf = async (folder: ReturnType<typeof link>) => {
      const box = await folder.boundingBox();
      assert(box);

      return { x: box.x + 10, y: box.y + box.height / 2 };
    };

    const dragTo = async (x: number, y: number) => {
      for (const distance of [12, 6, 0]) {
        await browser.mouse.move(x + distance, y);
      }
    };

    const from = await middleOf(button(screen, "Cuttings"));
    const to = await middleOf(link(screen, "Diagrams"));
    await browser.mouse.move(from.x, from.y);
    await browser.mouse.down();
    await dragTo(from.x + 20, from.y);
    await expect(screen.getByRole("heading", { name: "Other projects" })).toBeVisible();
    assert.deepEqual(await middleOf(link(screen, "Diagrams")), to);
    await dragTo(to.x, to.y);
    await browser.mouse.up();
    await expect(button(screen, "Cuttings")).toBeHidden();
    await expect(screen.getByRole("heading", { name: "Other projects" })).toBeHidden();

    await button(screen, "Actions for Diagrams").click();
    await screen.getByRole("menuitem", { name: "Edit", exact: true }).click();
    await dialog.getByRole("switch", { name: "Keep together" }).click();
    await dialog.getByRole("combobox", { name: "Location" }).selectOption({ label: "Field plans" });
    await dialog.getByRole("button", { name: "Save", exact: true }).click();
    await expect(dialog).toBeHidden();
    await link(screen, "Field plans").click();
    await button(screen, "Diagrams").click();
    await expect(button(screen, "Cuttings")).toBeVisible();
  },
);

testOwner(
  "[deterministic] an ordinary Library folder can be restored from Archive and Trash",
  async ({ fleet, browser, screen }) => {
    await browser.goto(`${fleet.url}/library`);

    await link(screen, "Folders").click();
    await button(screen, "Add").click();
    await button(screen, "New folder").click();
    const dialog = screen.getByRole("dialog");
    await dialog.getByRole("textbox", { name: "Name", exact: true }).fill("Shipping notes");
    await dialog.getByRole("button", { name: "Create folder" }).click();
    const folder = button(screen, "Shipping notes");

    const action = async (name: string) => {
      await button(screen, "Actions for Shipping notes").click();
      await screen.getByRole("menuitem", { name, exact: true }).click();
    };

    await expect(folder).toBeVisible();
    await action("Archive");
    await dialog.getByRole("textbox", { name: "Reason (optional)" }).fill("Orders shipped.");
    await dialog.getByRole("button", { name: "Archive item" }).click();
    await expect(folder).toBeHidden();
    await browser.setViewport({ width: 880, height: 800 });
    await chooseLayout(screen, "Regular");
    await link(screen, "Archive").click();
    await expect(link(screen, "Shipping notes")).toBeVisible();
    await expect(screen.getByText("Orders shipped.")).toBeVisible();
    await action("Restore");
    await expect(link(screen, "Shipping notes")).toBeHidden();
    await link(screen, "Back to folders").click();
    await expect(link(screen, "Archive")).toBeHidden();
    await expect(folder).toBeVisible();
    await action("Move to Trash");
    await expect(folder).toBeHidden();
    await link(screen, "Trash").click();
    await action("Restore");
    await expect(link(screen, "Shipping notes")).toBeHidden();
    await browser.goto(`${fleet.url}/library`);
    await link(screen, "Folders").click();
    await expect(folder).toBeVisible();
    await expect(button(screen, "Folders, sorted ascending")).toBeVisible();

    for (const layout of ["Small grid", "Big grid"]) {
      await chooseLayout(screen, layout);
      await link(screen, "Shipping notes").click();
      await expect(screen.getByRole("heading", { name: "Shipping notes" })).toBeVisible();
      await expect(screen.getByText("This folder is empty.")).toBeVisible();
      await link(screen, "Back to folders").click();
      await expect(link(screen, "Shipping notes")).toBeVisible();
    }
  },
);

testOwner(
  "[deterministic] an ordinary folder opens in Trash and restoring it brings back its files",
  async ({ fleet, browser, screen }) => {
    await browser.goto(`${fleet.url}/library`);
    await button(screen, "Add").click();
    await button(screen, "New folder").click();
    const dialog = screen.getByRole("dialog");
    await dialog.getByRole("textbox", { name: "Name", exact: true }).fill("Irrigation");
    await dialog.getByRole("button", { name: "Create folder" }).click();
    await expect(dialog).toBeHidden();
    await addItem(
      { fleet, browser, screen },
      "Pump",
      { "pump.md": "Check the lid." },
      "Irrigation",
    );
    await addItem({ fleet, browser, screen }, "Valve", { "valve.md": "Turn left." }, "Irrigation");

    await browser.goto(`${fleet.url}/library`);
    await link(screen, "Folders").click();
    await button(screen, "Actions for Irrigation").click();
    await screen.getByRole("menuitem", { name: "Move to Trash" }).click();
    await expect(button(screen, "Irrigation")).toBeHidden();
    await link(screen, "Trash").click();
    await link(screen, "Irrigation").click();
    await expect(link(screen, "Pump")).toBeVisible();
    await expect(link(screen, "Valve")).toBeVisible();
    await link(screen, "Open Trash").click();
    await button(screen, "Actions for Irrigation").click();
    await screen.getByRole("menuitem", { name: "Restore", exact: true }).click();
    await expect(screen.getByText("No deleted items or versions.")).toBeVisible();

    for (const [file, text] of [
      ["Pump", "Check the lid."],
      ["Valve", "Turn left."],
    ] as const) {
      await browser.goto(`${fleet.url}/library`);
      await link(screen, "Folders").click();
      await button(screen, "Irrigation").click();
      await link(screen, file).click();
      await expect(screen.getByText(text)).toBeVisible();
    }
  },
);

testOwner(
  "[deterministic] archived folders kept together still download a saved ZIP",
  async ({ fleet, browser, screen }) => {
    await browser.goto(`${fleet.url}/library`);
    await link(screen, "Folders").click();
    await chooseLayout(screen, "Big grid");
    await button(screen, "Add").click();
    await button(screen, "New folder").click();

    const dialog = screen.getByRole("dialog");
    await dialog.getByRole("textbox", { name: "Name", exact: true }).fill("Irrigation");
    await dialog.getByRole("button", { name: "Create folder" }).click();
    await expect(dialog).toBeHidden();
    await link(screen, "Irrigation").click();

    const parentAddress = await browser.url();
    const home = "<h1>Prime the pump</h1>";

    await addItem(
      { fleet, browser, screen },
      "Field plans",
      { "index.html": home, "site.css": "h1 { color: green; }" },
      "Irrigation",
    );
    const childAddress = await browser.url();
    const item = await itemIdFromAddress(browser);
    assert(item);

    await expect(link(screen, "Download")).toBeVisible();
    await browser.goto(parentAddress);
    await button(screen, "Actions for Irrigation").click();
    await screen.getByRole("menuitem", { name: "Move to Trash" }).click();
    await expect(link(screen, "Open Trash")).toBeVisible();
    await button(screen, "Actions for Field plans").click();
    await expect(screen.getByRole("menuitem", { name: "Open folder" })).toBeVisible();
    await expect(screen.getByRole("menuitem", { name: "Download" })).toHaveCount(0);
    await browser.goto(childAddress);
    await expect(link(screen, "Open Trash")).toBeVisible();
    await expect(link(screen, "Download")).toHaveCount(0);

    await link(screen, "Open Trash").click();
    await button(screen, "Actions for Irrigation").click();
    await screen.getByRole("menuitem", { name: "Restore", exact: true }).click();
    await expect(screen.getByText("No deleted items or versions.")).toBeVisible();
    await browser.goto(parentAddress);
    await button(screen, "Actions for Irrigation").click();
    await screen.getByRole("menuitem", { name: "Archive" }).click();
    await dialog.getByRole("button", { name: "Archive item" }).click();
    await expect(dialog).toBeHidden();
    await browser.goto(parentAddress);
    await button(screen, "Actions for Irrigation").click();
    await expect(screen.getByRole("menuitem", { name: "Restore" })).toBeVisible();
    await expect(screen.getByRole("menuitem", { name: "Download" })).toHaveCount(0);
    await screen.getByRole("menuitem", { name: "Restore" }).press("Escape");
    await button(screen, "Actions for Field plans").click();

    const savedZip = `/library-files/${item}/1`;
    await expect(screen.getByRole("menuitem", { name: "Download" })).toHaveAttribute(
      "href",
      savedZip,
    );
    await browser.goto(childAddress);
    await expect(link(screen, "Download")).toHaveAttribute("href", savedZip);

    const bytes = await browser.evaluate(async (address) => {
      const response = await fetch(address);

      if (!response.ok) {
        throw new Error(`ZIP request returned ${response.status}`);
      }

      return Array.from(new Uint8Array(await response.arrayBuffer()));
    }, savedZip);

    const zip = new ZipBuffer(Buffer.from(bytes));

    assert.deepEqual([...zip.keys()].toSorted(), [
      "Field plans v1/index.html",
      "Field plans v1/site.css",
    ]);
    assert.equal((await zip.get("Field plans v1/index.html").content()).toString(), home);
  },
);

testOwner(
  "[deterministic] a Library website opens alone in a new tab with the same sandbox",
  async ({ fleet, browser, screen }) => {
    await addItem({ fleet, browser, screen }, "Harbour prototype", {
      "index.html": '<h1>Harbour map</h1><a href="tides.html">Tides</a>',
      "tides.html": "<h1>Tide chart</h1>",
    });

    const item = await itemIdFromAddress(browser);
    const normal = await browser.url();
    const iframe = 'iframe[title="Harbour prototype: index.html"]';

    await expect(
      browser.frameLocator(iframe).getByRole("heading", { name: "Harbour map" }),
    ).toBeVisible();
    const standalone = await link(screen, "Open in new tab").getAttribute("href");

    assert.equal(standalone, `/library/${item}?standalone=true`);

    const chromiumBrowser = await chromium.launch();

    try {
      const page = await chromiumBrowser.newPage();
      await page.context().addCookies(await browser.cookies(fleet.url));
      await page.goto(normal);
      const sandbox = await page.locator(iframe).getAttribute("sandbox");
      assert(sandbox !== null);
      await page.goto(fleet.url + standalone);
      await page.frameLocator(iframe).getByRole("heading", { name: "Harbour map" }).waitFor();
      assert.equal(await page.title(), "Harbour prototype");
      assert.equal(await page.locator(iframe).getAttribute("sandbox"), sandbox);
      assert.equal(await page.getByRole("link", { name: "Download", exact: true }).count(), 0);
      await page.frameLocator(iframe).getByRole("link", { name: "Tides" }).click();
      await page.frameLocator(iframe).getByRole("heading", { name: "Tide chart" }).waitFor();
    } finally {
      await chromiumBrowser.close();
    }
  },
);

testOwner(
  "[deterministic] a nested Library folder downloads as a ZIP at desktop and phone widths",
  async ({ fleet, browser, screen }) => {
    await browser.goto(`${fleet.url}/library`);
    await link(screen, "Folders").click();
    await chooseLayout(screen, "Big grid");
    await button(screen, "Add").click();
    await button(screen, "New folder").click();
    const dialog = screen.getByRole("dialog");

    const createFolder = async (name: string) => {
      await dialog.getByRole("textbox", { name: "Name", exact: true }).fill(name);
      await dialog.getByRole("button", { name: "Create folder" }).click();
      await expect(dialog).toBeHidden();
    };

    await createFolder("Irrigation");
    await link(screen, "Irrigation").click();
    const folderAddress = await browser.url();
    await button(screen, "Actions for Irrigation").click();
    await screen.getByRole("menuitem", { name: "New folder" }).click();
    await createFolder("Field plans");
    await button(screen, "Actions for Field plans").click();
    await expect(screen.getByRole("menuitem", { name: "Download" })).toHaveCount(0);

    await addItem(
      { fleet, browser, screen },
      "Pump",
      { "pump.md": "Prime the pump." },
      "Irrigation / Field plans",
    );

    const chromiumBrowser = await chromium.launch();

    try {
      const reports = fleetReportDirectory(fleetDirectory());
      mkdirSync(reports, { recursive: true });

      for (const viewport of [
        { width: 1440, height: 1000 },
        { width: 390, height: 844 },
      ]) {
        const page = await chromiumBrowser.newPage({ viewport });
        await page.context().addCookies(await browser.cookies(fleet.url));
        await page.goto(folderAddress);
        await page.getByRole("button", { name: "Actions for Field plans" }).click();
        const downloadLink = page.getByRole("menuitem", { name: "Download", exact: true });
        await downloadLink.waitFor();
        await page.screenshot({
          path: path.join(reports, `folder-download-${viewport.width}.png`),
        });
        const started = page.waitForEvent("download");
        await downloadLink.click();
        const download = await started;
        assert.equal(download.suggestedFilename(), "Field plans.zip");

        const zip = new ZipBuffer(readFileSync(await download.path()));
        assert.deepEqual([...zip.keys()], ["Field plans/Pump.md"]);
        assert.equal(
          (await zip.get("Field plans/Pump.md").content()).toString(),
          "Prime the pump.",
        );

        await page.close();
      }

      const library = path.join(fleet.directory, "hub-data", "library");

      const saved = readdirSync(library, { recursive: true, encoding: "utf8" }).find(
        (file) => path.basename(file) === "Pump.md",
      );

      assert(saved);

      await fleet.stopHub();
      renameSync(path.join(library, saved), path.join(fleet.directory, "unavailable-pump.md"));
      await fleet.startHub();

      const page = await chromiumBrowser.newPage({ viewport: { width: 390, height: 844 } });
      await page.context().addCookies(await browser.cookies(fleet.url));
      await page.goto(folderAddress);
      await page.getByRole("button", { name: "Actions for Field plans" }).click();

      const downloadLink = page.getByRole("menuitem", { name: "Download", exact: true });
      const href = await downloadLink.getAttribute("href");
      assert(href);

      await page.waitForFunction(async (address) => {
        const [result] = await Promise.allSettled([fetch(address)]);

        if (result.status === "rejected") {
          return false;
        }

        await result.value.body?.cancel();

        return result.value.status === 404;
      }, href);
      await downloadLink.click();
      await page
        .getByText('Couldn\'t download this folder. The file "Pump.md" is unavailable.', {
          exact: true,
        })
        .waitFor();
    } finally {
      await chromiumBrowser.close();
    }
  },
);

testOwner(
  "[deterministic] an open Library shows a change made on another device",
  async ({ fleet, browser, screen }) => {
    await addItem({ fleet, browser, screen }, "Pump notes", { "notes.md": "Check the lid." });
    const item = await itemIdFromAddress(browser);
    await openPage(screen, "Library");
    await expect(screen.getByRole("link", { name: /^Pump notes/ })).toBeVisible();

    const renamed = await browser.evaluate(async (id: string) => {
      const response = await fetch("/client", {
        method: "POST",
        headers: { "content-type": "application/x-ndjson" },
        body: `${JSON.stringify({
          _tag: "Request",
          id: "1",
          tag: "EditLibraryItem",
          payload: { item: id, title: "Pump checks" },
          headers: [],
        })}\n`,
      });

      return response.text();
    }, item);

    assert.match(renamed, /"_tag":"Success"/);
    await expect(screen.getByRole("link", { name: /^Pump checks/ })).toBeVisible();
  },
);

async function connectReader({
  fleet,
  browser,
  screen,
}: {
  fleet: { url: string };
  browser: Browser;
  screen: Screen;
}) {
  await browser.goto(`${fleet.url}/settings/clients`);
  await button(screen, "Create token").click();
  await screen.getByRole("textbox", { name: "Client name" }).fill("Chat");
  await screen.getByRole("radio", { name: "All projects" }).check();
  await screen
    .getByRole("dialog", { name: "Create a token" })
    .getByRole("button", { name: "Create token", exact: true })
    .click();
  const address = await screen.getByRole("textbox", { name: "MCP address" }).inputValue();
  await button(screen, "Show token").click();
  const token = await screen.getByRole("textbox", { name: "Token" }).inputValue();

  return { address, token };
}

async function saveVersion(
  browser: Browser,
  item: string,
  { file, text, after }: { readonly file: string; readonly text: string; readonly after: number },
) {
  const saved = await browser.evaluate(
    async (version: { item: string; file: string; text: string; after: number }) => {
      const body = new Blob([version.text]);

      const request = JSON.stringify({
        _tag: "Request",
        id: "1",
        tag: "StartLibrarySave",
        payload: {
          save: crypto.randomUUID(),
          to: { _tag: "Version", item: version.item, expectedVersion: version.after },
          files: [{ path: version.file, size: body.size }],
        },
        headers: [],
      });

      const start = async () => {
        const headers = { "content-type": "application/x-ndjson" };
        const response = await fetch("/client", { method: "POST", headers, body: `${request}\n` });

        return response.text();
      };

      const address = /"address":"([^"]+)"/u.exec(await start())?.[1] ?? "";
      await fetch(`${address}/${encodeURIComponent(version.file)}`, { method: "PUT", body });

      return start();
    },
    { item, file, text, after },
  );

  assert.match(saved, /"_tag":"Saved"/);
}

testOwner(
  "[deterministic] a Library document does not outline the page after a key press",
  async ({ fleet, browser, screen }) => {
    const file = "Garden notes.md";

    await addItem({ fleet, browser, screen }, "Garden notes", { [file]: "Check the soil." });

    const main = screen.getByRole("main");
    const preview = screen.getByRole("region", { name: "Preview", exact: true });

    await preview.getByText(file, { exact: true }).click();
    await expect(main).toBeFocused();
    await browser.keyboard.press("ArrowDown");
    assert.equal(
      await browser.evaluate<string>(
        'getComputedStyle(document.querySelector("main")).outlineStyle',
      ),
      "none",
    );

    await link(screen, "Skip to content").press("Enter");
    await expect(browser).toHaveURL(/#content$/u);
    await expect(main).toBeFocused();
    await browser.keyboard.press("Tab");
    assert.ok(
      await browser.evaluate<boolean>(`document.activeElement.matches(":focus-visible") &&
        getComputedStyle(document.activeElement).outlineStyle !== "none"`),
    );
  },
);

testOwner(
  "[deterministic] a long version history does not extend the Library page",
  async ({ fleet, browser, screen }) => {
    const file = "Garden trials.md";

    const markdown = [
      "[Jump to the final checklist](#final-checklist)",
      ...Array.from({ length: 50 }, (_, index) => `- [ ] Check tray ${index + 1}`),
      "## Final checklist",
      "End of the garden trial.",
    ].join("\n\n");

    await addItem({ fleet, browser, screen }, "Garden trials", { [file]: markdown });
    const item = await itemIdFromAddress(browser);
    await browser.goto(`${fleet.url}/library`);

    for (let after = 1; after < 24; after += 1) {
      await saveVersion(browser, item, {
        file,
        text: `${markdown}\n\nEdition ${after + 1}.`,
        after,
      });
    }

    await browser.goto(`${fleet.url}/library/${item}/versions/2`);
    const openHistory = () => screen.getByRole("button", { name: "History" }).click();
    const versions = screen.getByRole("list", { name: "Versions" });
    await expect(screen.getByText("Older version")).toBeVisible();
    await openHistory();
    await expect(versions.getByRole("link", { name: /^Version 2\b/u })).toHaveAttribute(
      "aria-current",
      "page",
    );
    await expect(screen.getByRole("heading", { name: "Final checklist" })).toBeAttached();

    const { page, content } = await browser.evaluate<{ page: number; content: number }>(`({
      page: document.documentElement.scrollHeight,
      content: Math.ceil(document.querySelector("main").getBoundingClientRect().bottom + window.scrollY),
    })`);

    assert.ok(page <= content + 1, `The page is ${page}px but its content ends at ${content}px`);

    await expect(versions.getByRole("link", { name: /^Version /u })).toHaveCount(24);
    await expect(versions.getByRole("listitem").first()).toContainText("v24");
    await expect(versions.getByRole("listitem").last()).toContainText("v1");

    const currentVersionInList = await browser.evaluate<boolean>(`(() => {
      const list = document.querySelector('ol[aria-label="Versions"]');
      const selected = list.querySelector('[aria-current="page"]').getBoundingClientRect();
      const bounds = list.getBoundingClientRect();
      return selected.top >= bounds.top && selected.bottom <= bounds.bottom;
    })()`);

    assert.ok(currentVersionInList, "The selected version is visible within its list");

    await browser.keyboard.press("End");
    await expect(versions.getByRole("link", { name: /^Version 1\b/u })).toBeFocused();
    await browser.keyboard.press("ArrowUp");
    await expect(versions.getByRole("link", { name: /^Version 2\b/u })).toBeFocused();
    await browser.keyboard.press("Escape");
    await expect(screen.getByRole("button", { name: "History" })).toBeFocused();

    await browser.goto(`${fleet.url}/library/${item}`);
    await expect(screen.getByText("Latest", { exact: true })).toBeVisible();
    await openHistory();
    await expect(screen.getByRole("link", { name: /^Version 24\b/u })).toHaveAttribute(
      "aria-current",
      "page",
    );

    const olderRowTop = (scroll: boolean) =>
      browser.evaluate<number>(`(() => {
        const list = document.querySelector('ol[aria-label="Versions"]');
        const row = list.querySelector('a[href$="/versions/14"]').closest("li");
        if (${scroll}) list.scrollTop = row.offsetTop;
        return row.getBoundingClientRect().top - list.getBoundingClientRect().top;
      })()`);

    const beforeSave = await olderRowTop(true);

    await saveVersion(browser, item, { file, text: `${markdown}\n\nEdition 25.`, after: 24 });
    await expect(screen.getByRole("link", { name: /^Version 25\b/u })).toHaveAttribute(
      "aria-current",
      "page",
    );

    const afterSave = await olderRowTop(false);

    assert.ok(
      Math.abs(afterSave - beforeSave) <= 1,
      `The older version moved from ${beforeSave}px to ${afterSave}px within its list`,
    );
  },
);

const attack = "parent.postMessage('attack', '*')";

testOwner(
  "[deterministic] an agent shows a Library item in a chat, where its files open without running their code",
  async ({ fleet, browser, screen }) => {
    const reader = await connectReader({ fleet, browser, screen });

    await addItem({ fleet, browser, screen }, "Pump report", {
      "a-report.md": `# Which pump?\n\n<script>${attack}</script>\n\nSee [the maker](https://pumps.example.test/).`,
      "b-photo.svg": `<svg xmlns="http://www.w3.org/2000/svg" width="40" height="30" onload="${attack}"><script>${attack}</script><rect width="40" height="30"/></svg>`,
      "c-page.html": `<h1>Pumps</h1><script>${attack}; document.querySelector("h1").append(" ran a script")</script>`,
      "d-manual.pdf": pdf,
      "e-lid.stl": stl,
    });

    const item = await itemIdFromAddress(browser);

    for (const route of ["direct", "executor"] as const) {
      const chat = await startChatHost({ ...reader, item, route });

      try {
        await browser.goto(chat.url);
        const shown = browser.frameLocator("iframe[title='Library item']");
        const next = shown.getByRole("button", { name: "Next file" });
        await expect(shown.getByRole("heading", { name: "Which pump?" })).toBeVisible();
        await shown.getByRole("button", { name: "Previous file" }).click();
        await expect(shown.getByRole("img", { name: "Pump report, 30 × 20 × 0" })).toBeVisible();
        await shown.getByRole("link", { name: "Open in FleetFrog" }).click();
        await expect(screen.getByLabel("Opened link")).toContainText(
          `${fleet.url}/library/${item}`,
        );

        const fill = shown.getByRole("button", { name: "Fill the screen" });
        await fill.click();
        await shown.getByRole("button", { name: "Leave full screen" }).press("Escape");
        await expect(fill).toBeVisible();

        await next.click();
        await expect(shown.getByRole("heading", { name: "Which pump?" })).toBeVisible();
        await shown.getByRole("link", { name: "the maker" }).click();
        await expect(screen.getByLabel("Opened link")).toHaveText("https://pumps.example.test/");

        await next.click();
        await expect(shown.getByRole("img", { name: "Pump report" })).toBeVisible();
        await next.click();
        const page = shown.frameLocator("iframe[title='Pump report: c-page.html']");
        await expect(page.getByRole("heading", { name: "Pumps", exact: true })).toBeVisible();
        await expect(
          shown.getByText("Scripts don’t run in chats. Open this page in FleetFrog to use them."),
        ).toBeVisible();
        await shown.getByRole("button", { name: "Show the source" }).click();
        await expect(shown.getByRole("region", { name: "c-page.html" })).toContainText(
          "<h1>Pumps</h1><script>",
        );
        await next.click();
        await expect(shown.getByRole("region", { name: "Page 1 of 1" })).toContainText(
          "Pump manual",
        );
        await expect(screen.getByLabel("Messages")).not.toContainText("unexpected");

        const readable = await browser.evaluate(
          async (routes: string[]) => {
            const reads = await Promise.allSettled(routes.map((resource) => fetch(resource)));

            return reads.flatMap((read) =>
              read.status === "fulfilled"
                ? [[read.value.url, read.value.headers.get("cache-control")]]
                : [],
            );
          },
          [
            "/chat/viewer.js",
            "/chat/start.js",
            "/",
            "/client",
            "/auth/session",
            `/library-files/${item}/1/a-report.md`,
            `/library-previews/${item}/1`,
          ].map((resource) => `${fleet.url}${resource}`),
        );

        assert.deepEqual(readable, [
          [`${fleet.url}/chat/viewer.js`, "no-cache"],
          [`${fleet.url}/chat/start.js`, "no-cache"],
        ]);
      } finally {
        await chat.close();
      }
    }
  },
);

testOwner(
  "[deterministic] an item in a chat opens once the device can reach the hub, and fits its document",
  async ({ fleet, browser, screen }) => {
    const reader = await connectReader({ fleet, browser, screen });
    const viewer = `${fleet.url}/chat/viewer.js*`;
    const modules = `${fleet.url}/assets/*.js`;

    const chatHeight = () =>
      browser.evaluate<number>("document.querySelector('iframe').clientHeight");

    await addItem({ fleet, browser, screen }, "Pump report", {
      "report.md": `# Which pump?\n\n${"The spare pump is in the shed.\n\n".repeat(40)}`,
    });
    const report = await itemIdFromAddress(browser);

    await addItem({ fleet, browser, screen }, "Pump note", { "note.md": "The spare pump." });
    const note = await itemIdFromAddress(browser);

    await addItem({ fleet, browser, screen }, "Pump notes", {
      "a-note.md": "The spare pump.",
      "b-report.md": `# Which pump?\n\n${"The spare pump is in the shed.\n\n".repeat(40)}`,
    });
    const notes = await itemIdFromAddress(browser);

    const chat = await startChatHost({ ...reader, item: report, route: "direct" });
    const shortChat = await startChatHost({ ...reader, item: note, route: "direct" });
    const severalChat = await startChatHost({ ...reader, item: notes, route: "direct" });

    try {
      await browser.route(modules, (route) => route.abort());
      await browser.goto(chat.url);
      const shown = browser.frameLocator("iframe[title='Library item']");
      const again = shown.getByRole("button", { name: "Try again" });
      await expect(
        shown.getByRole("heading", { name: "This device can’t reach FleetFrog" }),
      ).toBeVisible();
      await again.click();
      await expect(again).toBeVisible();
      assert.equal(await chatHeight(), 420);

      await browser.unroute(modules);
      await again.click();
      await expect(shown.getByRole("heading", { name: "Which pump?" })).toBeVisible();
      await expect.poll(chatHeight).toBe(480);

      let failuresLeft = 2;
      let pending: Promise<void> | undefined;
      await browser.route(viewer, async (route) => {
        if (pending !== undefined) {
          const stalled = pending;
          pending = undefined;
          await stalled;

          return route.continue();
        }

        if (failuresLeft === 0) {
          return route.continue();
        }

        failuresLeft -= 1;

        return route.abort();
      });
      await browser.goto(severalChat.url);
      await expect(again).toBeVisible();
      await browser.setNetwork("offline");
      await browser.setNetwork("online");
      const nextFile = shown.getByRole("button", { name: "Next file" });
      await expect(shown.getByText("The spare pump.")).toBeVisible();
      assert.equal(await chatHeight(), 420);
      await nextFile.click();
      await expect.poll(chatHeight).toBe(480);
      await nextFile.click();
      await expect(shown.getByText("The spare pump.")).toBeVisible();
      assert.equal(await chatHeight(), 480);

      await browser.clock.install();
      await browser.addInitScript(`
        if (location.href === "about:srcdoc") {
          addEventListener("pagehide", () => {
            parent.postMessage({ jsonrpc: "2.0", method: "pagehide" }, "*");
          });
        }
        addEventListener("message", ({ data }) => {
          if (data === "visibilitychange") document.dispatchEvent(new Event(data));
          if (data === "online") window.dispatchEvent(new Event(data));
        });
      `);

      const messages = screen.getByLabel("Messages");
      failuresLeft = 2;
      await browser.goto(shortChat.url);
      await expect(again).toBeVisible();
      await again.click();
      await expect(shown.getByRole("button", { name: "Trying…" })).toBeVisible();
      await expect(again).toBeVisible();
      await again.click();
      await expect(shown.getByText("The spare pump.")).toBeVisible();
      await expect(messages).not.toContainText("pagehide");

      for (const [event, elapsed] of [
        ["online", 2_000],
        ["visibilitychange", 8_100],
        ["online", 8_100],
        ["Try again", 8_100],
      ] as const) {
        const stalled = Promise.withResolvers<void>();
        pending = stalled.promise;
        failuresLeft = event === "online" && elapsed > 8_000 ? 1 : 0;

        try {
          await browser.goto(shortChat.url);
          await browser.clock.runFor(elapsed);

          if (elapsed > 8_000) {
            await expect(again).toBeVisible();
          }

          if (event === "Try again") {
            await again.click();
          } else {
            await browser.evaluate(
              `document.querySelector("iframe").contentWindow.postMessage("${event}", "*")`,
            );
          }

          await expect(shown.getByText("The spare pump.")).toBeVisible();
          const late = browser.waitForResponse(viewer);
          stalled.resolve();
          await late;
          await expect(messages).not.toContainText("pagehide");
          assert.equal(
            await browser.evaluate(
              "document.querySelector('#heard').textContent.split('ui/initialize ').length - 1",
            ),
            1,
          );
        } finally {
          stalled.resolve();
        }
      }

      failuresLeft = 1;
      await browser.addInitScript(`
        document.addEventListener("DOMContentLoaded", () => {
          window.addEventListener("load", () => document.dispatchEvent(new Event("visibilitychange")));
        });
      `);
      await browser.goto(shortChat.url);
      await expect(shown.getByText("The spare pump.")).toBeVisible();
      await expect.poll(async () => (await chatHeight()) < 200).toBe(true);
    } finally {
      await chat.close();
      await shortChat.close();
      await severalChat.close();
    }
  },
);

const lowerDam = `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="200"><rect width="400" height="200"/></svg>`;

const dot = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

testOwner(
  "[deterministic] thumbnails fill their frames and opened pictures show whole without enlarging small photos",
  async ({ fleet, screen, browser }) => {
    const drawing = (size: string) =>
      `<svg xmlns="http://www.w3.org/2000/svg" ${size}><rect width="100%" height="100%" fill="#2f7a45"/></svg>`;

    const fits = (pictures: string) =>
      browser.evaluate<ReadonlyArray<string>>(`Promise.all(
        Array.from(document.querySelectorAll(${JSON.stringify(pictures)}), async (image) => {
          await image.decode();
          const shown = image.getBoundingClientRect();
          const frame = image.parentElement.getBoundingClientRect();

          const whole =
            shown.top >= frame.top &&
            shown.bottom <= frame.bottom &&
            shown.left >= frame.left &&
            shown.right <= frame.right;

          return whole ? getComputedStyle(image).objectFit : "cut off";
        }),
      )`);

    const savedPictures = 'a[href^="/library/"] img[src^="/library-files/"]';

    await addItem({ fleet, browser, screen }, "Dam survey", {
      "dot.png": dot,
      "tall.svg": drawing('width="400" height="1800"'),
      "wide.svg": drawing('width="2400" height="500"'),
    });

    await button(screen, "Show dot.png").click();
    await expect(screen.getByRole("img", { name: "Dam survey: dot.png" })).toBeVisible();
    assert.deepEqual(await fits('[role="region"] img'), ["scale-down"]);
    assert.deepEqual(await fits('ul[aria-label="Images"] img'), [
      "scale-down",
      "contain",
      "contain",
    ]);

    await addItem({ fleet, browser, screen }, "Spillway", {
      "tall.svg": drawing('width="400" height="1800"'),
    });

    await browser.goto(`${fleet.url}/library`);

    for (const layout of ["Big grid", "Small grid", "Regular"]) {
      await chooseLayout(screen, layout);
      await expect(link(screen, "Spillway")).toBeVisible();
      assert.deepEqual(await fits(savedPictures), ["cover", "cover"]);
    }

    await chooseLayout(screen, "Compact");
    assert.deepEqual(await fits(savedPictures), []);
    await browser.reload();
    await expect(link(screen, "Spillway")).toBeVisible();
    assert.deepEqual(
      await browser.evaluate(`performance.getEntriesByType("resource")
        .filter(({ name }) => /^\\/library-(files|previews)\\//.test(new URL(name).pathname))
        .map(({ name }) => name)`),
      [],
    );

    await addItem({ fleet, browser, screen }, "Dam notes", {
      "notes.md": "![Plan](plan.svg)\n\n![Mark](mark.svg)",
      "plan.svg": drawing('viewBox="0 0 40 20"'),
      "mark.svg": drawing('width="24" height="24"'),
    });

    const widthOf = (name: string) =>
      browser.evaluate<number>(
        `document.querySelector('[role="region"] img[alt="${name}"]').getBoundingClientRect().width`,
      );

    await expect(screen.getByRole("img", { name: "Mark" })).toBeVisible();
    assert.equal(await widthOf("Mark"), 24);
    assert.equal(
      await widthOf("Plan"),
      await browser.evaluate<number>(`(() => {
      const paragraph = document.querySelector('[role="region"] img[alt="Plan"]').parentElement;

      return Math.min(paragraph.getBoundingClientRect().width, 1.4 * innerHeight);
    })()`),
    );
  },
);

testOwner(
  "[deterministic] a saved document shows its pictures and sections, and its links lead around it",
  async ({ fleet, browser, screen }) => {
    const filler = "The spare pump is in the shed.\n\n".repeat(40);

    await addItem({ fleet, browser, screen }, "Pump guide", {
      "guide.md": [
        "# Pumps",
        "![Lower dam](dam.svg) ![Tracker](https://example.test/pixel.png)",
        "Read [the losses](#losses) first.[^lift]",
        "## Lift",
        filler,
        "<details>\n<summary>Workings</summary>\n\n## Losses\n\nAdd 10% for bends.\n\n</details>",
        "## Flow",
        filler,
        "[^lift]: From the low water mark.",
      ].join("\n\n"),
      "dam.svg": lowerDam,
      "spare.md": `# Spare\n\n${filler}\n\n## Flow`,
    });

    const dam = screen.getByRole("img", { name: "Lower dam" });
    await expect(dam).toBeVisible();

    const { ratio, sources } = await browser.evaluate<{
      ratio: string;
      sources: string[];
    }>(`(() => {
      const pictures = Array.from(document.querySelectorAll("[role=region] img"));

      return {
        ratio: getComputedStyle(pictures[0]).aspectRatio,
        sources: pictures.map(({ src }) => new URL(src).pathname),
      };
    })()`);

    assert.equal(ratio, "400 / 200");
    assert(sources.every((source) => source.startsWith("/library-files/")));

    const losses = screen.getByRole("heading", { name: "Losses" });
    await expect(losses).toBeHidden();
    await link(screen, "the losses").click();
    await expect(losses).toBeFocused();
    await expect(losses).toBeInViewport();

    await browser.back();
    await expect(link(screen, "the losses")).toBeInViewport();

    await browser.forward();
    await expect(losses).toBeInViewport();

    await browser.reload();
    await expect(losses).toBeInViewport();
    await browser.back();
    await expect(link(screen, "the losses")).toBeInViewport();

    await button(screen, "Contents").click();
    await screen.getByRole("link", { name: "Flow", exact: true }).click();
    await expect(screen.getByRole("heading", { name: "Flow" })).toBeFocused();

    await link(screen, "Footnote 1").click();
    await expect(screen.getByText("From the low water mark.")).toBeInViewport();
    await link(screen, "Back to footnote 1 in the text").click();
    await expect(link(screen, "Footnote 1")).toBeFocused();

    await button(screen, "Contents").click();
    await screen.getByRole("link", { name: "Flow", exact: true }).click();
    await screen.getByRole("button", { name: /^spare\.md/ }).click();
    await expect(screen.getByRole("heading", { name: "Spare" })).toBeInViewport();
    expect(new URL(await browser.url()).hash).toBe("");
  },
);

testOwner(
  "[deterministic] an open document follows new versions without moving the reader",
  async ({ fleet, browser, screen }) => {
    const line = (number: number) => `Check valve ${number} before the pump starts.`;
    const lines = Array.from({ length: 80 }, (_, index) => line(index + 1));

    const guide = (start: string, reading: string) =>
      [
        "# Pumps",
        start,
        ...lines.slice(0, 40),
        reading,
        "<details>\n<summary>Workings</summary>\n\nAdd 10% for bends.\n\n</details>",
        ...lines.slice(40),
      ].join("\n\n");

    const file = "Pump guide.md";
    await addItem({ fleet, browser, screen }, "Pump guide", {
      [file]: guide("Start here.", "Lift by hand."),
    });
    const item = await itemIdFromAddress(browser);

    for (const width of [1280, 390]) {
      await browser.setViewport({ width, height: 800 });
      await browser.goto(`${fleet.url}/library/${item}`);
      await screen.getByText("Workings").click();
      const workings = screen.getByText("Add 10% for bends.");
      await expect(workings).toBeVisible();

      const placeOf = (text: string) =>
        browser.evaluate<number>(
          `Math.round(Array.from(document.querySelectorAll("[data-printed-document] p")).find(({ textContent }) => textContent === ${JSON.stringify(text)}).getBoundingClientRect().top)`,
        );

      const read = line(41);
      const before = await placeOf(read);
      const first = width === 1280 ? 1 : 4;

      for (const step of [0, 1, 2]) {
        const added = Array.from({ length: step * 6 + 3 }, () => `Added at ${width}.`);
        const start = [`Edition ${width + step}.`, ...added].join("\n\n");
        const text = guide(start, `Lift with ${width + step} hands.`);
        await saveVersion(browser, item, { file, text, after: first + step });
      }

      await expect(screen.getByText(`Lift with ${width + 2} hands.`)).toBeInViewport();
      await expect(screen.getByRole("button", { name: /^Updated by you/ })).toBeVisible();
      await expect(workings).toBeVisible();
      assert(Math.abs((await placeOf(read)) - before) <= 2);
    }

    await screen.getByRole("button", { name: "History" }).click();
    const versions = screen.getByRole("list", { name: "Versions" });
    await expect(versions.getByRole("link", { name: /^Version /u })).toHaveCount(7);
    await browser.keyboard.press("Escape");
    await screen.getByRole("button", { name: /^Updated by you/ }).click();
    await expect(screen.getByText("Edition 392.")).toBeInViewport();
  },
);

testOwner(
  "[deterministic] a document is ticked and edited on its page, and nothing typed is lost",
  async ({ fleet, browser, screen }) => {
    const file = "Pump chores.md";
    await addItem({ fleet, browser, screen }, "Pump chores", {
      [file]: "# Chores\n\n- [ ] Prime the pump\n- [ ] Order a hose\n",
    });
    const item = await itemIdFromAddress(browser);
    const editor = screen.getByRole("textbox", { name: `Text of ${file}` });
    const task = (name: string) => screen.getByRole("checkbox", { name });

    await task("Prime the pump").click();
    await task("Order a hose").click();
    await expect(screen.getByText("Version 2", { exact: false }).first()).toBeVisible();
    await expect(screen.getByText("Saved", { exact: true }).first()).toBeVisible();
    assert.equal(
      await browser.evaluate<number>(`document.querySelectorAll("[data-changed]").length`),
      0,
    );
    await browser.reload();
    await expect(task("Prime the pump")).toBeChecked();
    await expect(task("Order a hose")).toBeChecked();

    await button(screen, "Edit").click();
    await button(screen, "Find").click();
    const find = screen.getByRole("textbox", { name: "Find in file" });
    await find.fill("or");
    await browser.keyboard.press("Enter");
    await browser.keyboard.press("Enter");
    await expect(find).toBeFocused();
    await expect(screen.getByText("2 of 2", { exact: true })).toBeVisible();
    await find.fill("Chores");
    await browser.keyboard.press("Enter");
    await editor.press("ArrowRight");
    await button(screen, "Next match").click();
    assert.equal(
      await browser.evaluate<number>(`document.querySelector("textarea").selectionStart`),
      2,
    );
    await browser.keyboard.press("Escape");
    await expect(editor).toBeFocused();
    await browser.setViewport({ width: 1280, height: 800 });
    await editor.fill("# Chores\n\nAll done on Friday.\n");
    await expect(screen.getByRole("region", { name: "Preview" })).toContainText(
      "All done on Friday.",
    );
    await saveVersion(browser, item, { file, text: "# Chores\n\nSwept the shed.\n", after: 2 });
    await expect(
      screen.getByText("Version 3 was saved while you were editing.", { exact: false }),
    ).toBeVisible();
    await expect(editor).toHaveValue("# Chores\n\nAll done on Friday.\n");

    const drafts = () =>
      browser.evaluate<number>(
        `Object.keys(localStorage).filter((key) => key.startsWith("fleetfrog.draft.")).length`,
      );

    await browser.evaluate(`(() => {
      document.querySelector("textarea").readOnly = true;
      const otherTab = document.body.appendChild(document.createElement("iframe")).contentWindow.localStorage;
      Object.keys(otherTab).filter((key) => key.startsWith("fleetfrog.draft.")).forEach((key) => otherTab.removeItem(key));
    })()`);
    await expect.poll(drafts).toBe(1);
    await browser.evaluate(`void (document.querySelector("textarea").readOnly = false)`);

    await browser.evaluate(`(() => {
      const otherTab = document.querySelector("body > iframe").contentWindow.localStorage;
      const mine = Object.keys(otherTab).find((key) => key.startsWith("fleetfrog.draft."));
      const takenOver = mine.replace(/[^.]+$/, "another-tab");
      const draft = JSON.parse(otherTab.getItem(mine));
      otherTab.setItem(takenOver, JSON.stringify({ ...draft, text: draft.text + "Another edit" }));
      otherTab.setItem(takenOver, "");
      otherTab.removeItem(takenOver);
    })()`);
    await expect.poll(drafts).toBe(0);
    await editor.fill("# Chores\n\nAll done on Friday.\n");
    await expect.poll(drafts).toBe(1);

    await browser.setViewport({ width: 390, height: 800 });
    await button(screen, "Preview").click();
    await expect(editor).toBeHidden();
    await button(screen, "Write").click();
    await browser.reload();
    await button(screen, "Continue editing").click();
    await expect(editor).toHaveValue("# Chores\n\nAll done on Friday.\n");

    await browser.setNetwork("offline");
    await button(screen, "Save").click();
    await expect(button(screen, "Saving…")).toBeVisible();
    await browser.setNetwork("online");
    const mine = screen.getByRole("radio", { name: "Your draft" });
    await expect(mine).toBeVisible({ timeout: 60_000 });
    await mine.check();
    await button(screen, "Save version").click();
    await expect(mine).toBeHidden({ timeout: 60_000 });
    await expect(screen.getByText("All done on Friday.")).toBeVisible();
    await expect(button(screen, "Edit")).toBeVisible();
    await browser.goto(`${fleet.url}/library/${item}/versions/3`);
    await expect(screen.getByText("Swept the shed.")).toBeVisible();

    await browser.goto(`${fleet.url}/library/${item}`);
    await browser.evaluate(
      `void (Storage.prototype.setItem = () => { throw new DOMException("Full", "QuotaExceededError") })`,
    );
    await button(screen, "Edit").click();
    await editor.fill("Not kept by this browser.");
    await button(screen, "Close editor").click();
    await button(screen, "Keep editing").click();
    await expect(editor).toHaveValue("Not kept by this browser.");
  },
);

const fillStorage = (browser: Browser) =>
  browser.evaluate(() => {
    let size = 0;

    for (let step = 2 ** 22; step > 0; step >>= 1) {
      try {
        localStorage.setItem("filler", "x".repeat(size + step));
        size += step;
      } catch (error) {
        if (!(error instanceof DOMException && error.name === "QuotaExceededError")) {
          throw error;
        }
      }
    }

    return size;
  });

testOwner(
  "[deterministic] reload warns until the latest Library edit fits in browser storage",
  async ({ fleet, browser, screen }) => {
    await addItem({ fleet, browser, screen }, "Garden", { "garden.md": "Seedlings" });
    await button(screen, "Edit").click();

    const editor = screen.getByRole("textbox", { name: "Text of Garden.md" });
    await editor.fill("Plant in spring");
    await fillStorage(browser);

    const dialogs: string[] = [];

    await browser.onDialog(async (dialog) => {
      dialogs.push(dialog.type);
      await dialog.dismiss();
    });

    await browser.evaluate(`(() => {
      const field = document.querySelector("textarea");
      field.dispatchEvent(new Event("input", { bubbles: true }));
      field.value = "Plant in autumn";
      field.dispatchEvent(new Event("input", { bubbles: true }));
      location.reload();
    })()`);
    await expect.poll(() => dialogs).toEqual(["beforeunload"]);
    await expect(editor).toHaveValue("Plant in autumn");

    await browser.evaluate('localStorage.removeItem("filler")');
    await browser.reload();
    await button(screen, "Continue editing").click();
    await expect(editor).toHaveValue("Plant in autumn");
    assert.deepEqual(dialogs, ["beforeunload"]);
  },
);

testOwner(
  "[deterministic] discarding an older draft makes room for the latest edit before sign-out",
  async ({ fleet, browser, screen }) => {
    await addItem({ fleet, browser, screen }, "Garden", { "garden.md": "Seedlings" });
    await button(screen, "Edit").click();

    const editor = screen.getByRole("textbox", { name: "Text of Garden.md" });
    await editor.fill("Plant in spring");
    await fillStorage(browser);
    await browser.reload();
    await button(screen, "Continue editing").click();
    await expect(editor).toHaveValue("Plant in spring");
    await browser.reload();
    await button(screen, "Continue editing").click();
    await editor.fill("Plant in autumn");
    await button(screen, "Account menu for E2E owner").click();
    await button(screen, "Sign out").click();

    const drafts = () =>
      browser.evaluate(() =>
        Object.keys(localStorage)
          .filter((key) => key.startsWith("fleetfrog.draft."))
          .map((key) => localStorage.getItem(key)?.includes("Plant in autumn") ?? false),
      );

    await button(screen, "Discard and sign out").click();
    await expect.poll(drafts).toEqual([true]);
    await button(screen, "Discard and sign out").click();
    await expect(screen.getByRole("textbox", { name: "Email" })).toBeVisible();
    assert.deepEqual(await drafts(), []);
  },
);

for (const choice of ["Discard and sign out", "Keep and sign out", "no stored draft"]) {
  testOwner(
    `[deterministic] sign-out protects the only copy of an edit with ${choice}`,
    async ({ fleet, browser, screen }) => {
      await addItem({ fleet, browser, screen }, "Garden", { "garden.md": "Seedlings" });
      await button(screen, "Edit").click();

      const editor = screen.getByRole("textbox", { name: "Text of Garden.md" });
      const latest = "Plant in autumn, when the ground is cool.";
      await expect(editor).toBeVisible();

      if (choice !== "no stored draft") {
        await editor.fill("Plant in spring");
      }

      await fillStorage(browser);
      await editor.fill(latest);
      await button(screen, "Account menu for E2E owner").click();
      await button(screen, "Sign out").click();

      if (choice !== "no stored draft") {
        await button(screen, choice).click();
      }

      await button(screen, "Keep editing").click();

      const session = await browser.evaluate(async () => (await fetch("/auth/session")).text());

      assert.partialDeepStrictEqual(JSON.parse(session), { _tag: "SignedIn" });
      await expect(editor).toHaveValue(latest);
      await button(screen, "Save").click();
      await button(screen, "Edit").click();
      await expect(editor).toHaveValue(latest);
    },
  );
}

for (const scenario of ["new typing", "an undo before autosave", "a delayed handover"]) {
  testOwner(
    `[deterministic] discard keeps only later edits with ${scenario}`,
    async ({ fleet, browser, screen }) => {
      await addItem({ fleet, browser, screen }, "Garden", { "garden.md": "Seedlings" });
      await button(screen, "Edit").click();
      await expect(screen.getByRole("textbox", { name: "Text of Garden.md" })).toBeVisible();
      const later = scenario === "new typing";
      const handover = scenario === "a delayed handover";

      const kept = await browser.evaluate<string[]>(`new Promise(resolve => {
        const other = document.body.appendChild(document.createElement("iframe")).contentWindow.localStorage;
        const drafts = () => Object.keys(other).filter(key => key.startsWith("fleetfrog.draft."));
        const field = document.querySelector("textarea");
        const type = text => {
          field.value = text;
          field.dispatchEvent(new Event("input", { bubbles: true }));
        };
        field.focus();
        type("Old draft");
        const original = drafts()[0];
        if (${handover}) {
          other.setItem(original.replace(/[^.]+$/, "another-tab"), other.getItem(original));
          other.removeItem(original);
          type("Second draft");
          field.blur();
        } else if (!${later}) {
          type("Old draft!");
          type("Old draft");
        }
        const keys = drafts();
        addEventListener("storage", event => {
          if (event.key === keys.at(-1) && event.newValue === null) {
            field.blur();
            resolve(drafts().map(key => JSON.parse(other.getItem(key)).text));
          }
        });
        for (const key of keys) {
          other.setItem(key, "");
          other.removeItem(key);
        }
        if (${later}) {
          type("New planting notes");
          field.blur();
        }
      })`);

      assert.deepEqual(kept, later ? ["New planting notes"] : []);
    },
  );
}

for (const action of ["save", "discard original first", "discard original last", "replace"]) {
  testOwner(
    `[deterministic] an undo that did not fit follows the confirmed revision on ${action}`,
    async ({ fleet, browser, screen }) => {
      await addItem({ fleet, browser, screen }, "Garden", { "garden.md": "Seedlings" });
      await button(screen, "Edit").click();
      await expect(screen.getByRole("textbox", { name: "Text of Garden.md" })).toBeVisible();

      const remaining = await browser.evaluate<string[]>(`new Promise(resolve => {
        const other = document.body.appendChild(document.createElement("iframe")).contentWindow.localStorage;
        const drafts = () => Object.keys(other).filter(key => key.startsWith("fleetfrog.draft."));
        const field = document.querySelector("textarea");
        const type = text => {
          field.focus();
          field.value = text;
          field.dispatchEvent(new Event("input", { bubbles: true }));
          field.blur();
        };
        type("Plant in autumn");
        const first = drafts()[0];
        const sibling = first.replace(/[^.]+$/, "another-tab");
        other.setItem(sibling, other.getItem(first));
        type("Plant");
        const shorter = drafts().find(key => key !== sibling);
        const write = Storage.prototype.setItem;
        Storage.prototype.setItem = () => { throw new DOMException("Full", "QuotaExceededError") };
        type("Plant in autumn");
        Storage.prototype.setItem = write;
        const save = ${action === "save"};
        const keys = save ? [sibling] : [sibling, shorter];
        if (${action === "discard original last"}) keys.reverse();
        if (${action === "replace"}) {
          const next = JSON.parse(other.getItem(sibling));
          keys[0] = sibling + ":next";
          other.setItem(keys[0], JSON.stringify({ ...next, text: "Harvest" }));
          other.removeItem(sibling);
        }
        addEventListener("storage", event => {
          if (event.key === keys.at(-1) && event.newValue === null) {
            resolve(drafts().map(key => JSON.parse(other.getItem(key)).text));
          }
        });
        for (const key of keys) {
          other.setItem(key, save ? "saved" : "");
          other.removeItem(key);
        }
      })`);

      assert.deepEqual(remaining, action === "replace" ? ["Plant in autumn"] : []);
    },
  );
}

testOwner(
  "[deterministic] a pending save warns before closing when the latest edit did not fit",
  async ({ fleet, browser, screen }) => {
    await addItem({ fleet, browser, screen }, "Garden", { "garden.md": "Seedlings" });
    await button(screen, "Edit").click();
    await expect(screen.getByRole("textbox", { name: "Text of Garden.md" })).toBeVisible();
    await browser.setNetwork("offline");
    await browser.evaluate(`(() => {
      const field = document.querySelector("textarea");
      field.focus();
      field.value = "First";
      field.dispatchEvent(new Event("input", { bubbles: true }));
      Storage.prototype.setItem = () => { throw new DOMException("Full", "QuotaExceededError") };
      field.value = "More than fits";
      field.dispatchEvent(new Event("input", { bubbles: true }));
      field.dispatchEvent(new KeyboardEvent("keydown", { key: "s", ctrlKey: true, bubbles: true }));
    })()`);
    await expect(button(screen, "Saving…")).toBeVisible();
    await button(screen, "Close editor").click();
    await button(screen, "Keep editing").click();
    await browser.setNetwork("online");
    await expect(button(screen, "Edit")).toBeVisible();
  },
);

for (const scenario of [
  "discarding in the other editor",
  "discarding an earlier edit at sign-out",
  "undoing before sign-out",
  "making room after a failed resume",
  "making room after a failed restore",
]) {
  testOwner(
    `[deterministic] resuming with full storage supports ${scenario}`,
    async ({ fleet, browser, screen }) => {
      await addItem({ fleet, browser, screen }, "Garden", { "garden.md": "Seedlings" });
      const editor = screen.getByRole("textbox", { name: "Text of Garden.md" });
      const original = "Plant in autumn";
      const changed = "Plant in spring instead";
      await button(screen, "Edit").click();
      await editor.fill(original);
      await browser.reload();
      await browser.evaluate(`(() => {
        const other = document.body.appendChild(document.createElement("iframe")).contentWindow.localStorage;
        other.setItem("fleetfrog.draft.filler", "Full");
        const write = Storage.prototype.setItem;
        Storage.prototype.setItem = function(key, value) {
          if (key.startsWith("fleetfrog.draft.") && this.getItem("fleetfrog.draft.filler")) {
            throw new DOMException("Full", "QuotaExceededError");
          }
          write.call(this, key, value);
        };
      })()`);
      await button(screen, "Continue editing").click();
      await expect(editor).toHaveValue(original);
      const undo = scenario === "undoing before sign-out";
      const edited = scenario === "discarding an earlier edit at sign-out";

      if (edited || undo) {
        await editor.fill(changed);

        if (undo) {
          await editor.fill(original);
        }

        await browser.evaluate(`document.querySelector("textarea").blur()`);
      }

      const before = scenario === "making room after a failed restore";
      const resume = scenario === "making room after a failed resume";

      const texts = await browser.evaluate<string[]>(`new Promise(resolve => {
        const other = document.querySelector("body > iframe").contentWindow.localStorage;
        const drafts = () => Object.keys(other).filter(k => k.startsWith("fleetfrog.draft.["));
        const key = drafts()[0];
        const filler = "fleetfrog.draft.filler";
        const last = ${before || resume} ? filler : key;
        addEventListener("storage", event => {
          if (event.key === last && event.newValue === null) {
            resolve(drafts().map(k => JSON.parse(other.getItem(k)).text));
          }
          if (${before} && event.key === key && event.newValue === null) other.removeItem(filler);
        });
        if (${edited || undo}) other.setItem(key, "");
        if (!${before}) other.removeItem(filler);
        if (!${resume}) other.removeItem(key);
      })`);

      assert.deepEqual(texts, undo ? [] : [edited ? changed : original]);
      await button(screen, "Close editor").click();
      await expect(editor).toBeHidden();
    },
  );
}

for (const saving of [false, true]) {
  testOwner(
    saving
      ? "[deterministic] a local copy made by Save stays discarded while the save is pending"
      : "[deterministic] a failed write retries when discarding an unrelated draft frees space",
    async ({ fleet, browser, screen }) => {
      await addItem({ fleet, browser, screen }, "Garden", { "garden.md": "Seedlings" });
      await button(screen, "Edit").click();
      const editor = screen.getByRole("textbox", { name: "Text of Garden.md" });
      await expect(editor).toBeVisible();
      await browser.evaluate(`(() => {
        const other = document.body.appendChild(document.createElement("iframe")).contentWindow.localStorage;
        const write = Storage.prototype.setItem;
        Storage.prototype.setItem = function(key, value) {
          if (key.startsWith("fleetfrog.draft.")) {
            const sibling = ${saving}
              ? key.replace(/[^.]+$/, "another-tab")
              : key.replace(/[^.]+[.][^.]+$/, "another-draft.another-tab");
            other.setItem(sibling, JSON.stringify({ ...JSON.parse(value), text: "Earlier" }));
            Storage.prototype.setItem = write;
            throw new DOMException("Full", "QuotaExceededError");
          }
          write.call(this, key, value);
        };
      })()`);
      await editor.fill("New notes");

      if (saving) {
        await browser.setNetwork("offline");
        await button(screen, "Save").click();
        await expect(button(screen, "Saving…")).toBeVisible();
      }

      const remaining = await browser.evaluate<string[]>(`new Promise(resolve => {
        const other = document.querySelector("body > iframe").contentWindow.localStorage;
        const drafts = () => Object.keys(other).filter(key => key.startsWith("fleetfrog.draft."));
        const keys = drafts();
        addEventListener("storage", event => {
          if (event.key === keys.at(-1) && event.newValue === null) {
            resolve(drafts().map(key => JSON.parse(other.getItem(key)).text));
          }
        });
        for (const key of keys) {
          other.setItem(key, "");
          other.removeItem(key);
        }
      })`);

      await browser.setNetwork("online");
      assert.deepEqual(remaining, saving ? [] : ["New notes"]);
    },
  );
}

for (const full of [false, true]) {
  testOwner(
    full
      ? "[deterministic] a paused editor keeps its text when another tab saves different text with full storage"
      : "[deterministic] a paused editor stays clear after another tab saves its draft and discards a replacement",
    async ({ fleet, browser, screen }) => {
      await addItem({ fleet, browser, screen }, "Garden", { "garden.md": "Seedlings" });
      const address = await browser.url();
      const other = await chromium.launch();

      try {
        const context = await other.newContext({
          viewport: await browser.evaluate<{ width: number; height: number }>(
            "({ width: innerWidth, height: innerHeight })",
          ),
        });

        await context.addCookies(await browser.cookies(fleet.url));
        const first = await context.newPage();
        const second = await context.newPage();
        const press = (name: string) => second.getByRole("button", { name, exact: true }).click();
        const editor = second.getByRole("textbox", { name: "Text of Garden.md" });
        const debuggerSession = await context.newCDPSession(first);
        await first.goto(address);
        await first.getByRole("button", { name: "Edit", exact: true }).click();
        await first.getByRole("textbox", { name: "Text of Garden.md" }).fill("First notes");
        await first.evaluate(`addEventListener("storage", ({ key }) => {
        if (key === "done") localStorage.setItem("processed", "true");
      })`);
        await debuggerSession.send("Debugger.enable");
        await debuggerSession.send("Debugger.pause");

        try {
          await second.goto(address);

          if (full) {
            await second.evaluate(`(() => {
            const write = Storage.prototype.setItem;
            Storage.prototype.setItem = function(key, value) {
              if (key.startsWith("fleetfrog.draft.") && Object.keys(this).some(k => k.startsWith("fleetfrog.draft.")) && !this.getItem(key)) {
                throw new DOMException("Full", "QuotaExceededError");
              }
              write.call(this, key, value);
            };
          })()`);
          }

          await press("Continue editing");
          assert.equal(await editor.inputValue(), "First notes");

          if (full) {
            await editor.fill("Different notes");
          }

          await press("Save");
          await press("Edit");
          await editor.fill("Later notes");
          await second.evaluate(() => {
            for (const key of Object.keys(localStorage)) {
              if (key.startsWith("fleetfrog.draft.")) {
                localStorage.setItem(key, "");
                localStorage.removeItem(key);
              }
            }

            localStorage.setItem("done", "true");
          });
        } finally {
          await debuggerSession.send("Debugger.resume");
        }

        await first.waitForFunction(() => localStorage.getItem("processed"));
        assert.deepEqual(
          await first.evaluate(() =>
            Object.keys(localStorage)
              .filter((key) => key.startsWith("fleetfrog.draft."))
              .map((key) => localStorage.getItem(key)?.includes("First notes")),
          ),
          full ? [true] : [],
        );
      } finally {
        await other.close();
      }
    },
  );
}

testOwner(
  "[deterministic] signing out keeps unsaved drafts or discards them, even one open in another tab",
  async ({ fleet, browser, screen }) => {
    const file = "Pump chores.md";
    const saved = "# Chores\n\nPrime the pump.\n";
    const draft = "# Chores\n\nPrime the pump on Friday.\n";
    await addItem({ fleet, browser, screen }, "Pump chores", { [file]: saved });
    const address = await browser.url();
    const other = await chromium.launch();

    try {
      const context = await other.newContext({
        viewport: await browser.evaluate<{ width: number; height: number }>(
          "({ width: innerWidth, height: innerHeight })",
        ),
      });

      await context.addCookies(await browser.cookies(fleet.url));
      const editing = await context.newPage();
      const page = await context.newPage();
      const press = (name: string) => page.getByRole("button", { name, exact: true }).click();

      const question = page.getByText(
        "You have an unsaved Library draft. Keep it in this browser?",
      );

      const editor = editing.getByRole("textbox", { name: `Text of ${file}` });
      const email = page.getByRole("textbox", { name: "Email" });
      const sessionChanged = editing.getByText("Your session changed");

      const drafts = () =>
        page.evaluate(() =>
          Object.keys(localStorage).filter((key) => key.startsWith("fleetfrog.draft.")),
        );

      const askToSignOut = async () => {
        await press("Account menu for E2E owner");
        await press("Sign out");
        await question.waitFor();
      };

      await editing.goto(address);
      await editing.getByRole("button", { name: "Edit", exact: true }).click();
      await editor.fill(draft);
      await page.goto(address);

      await askToSignOut();
      assert.equal(await page.locator(":focus").textContent(), await question.textContent());
      await page.keyboard.press("Escape");
      await question.waitFor({ state: "hidden" });
      assert.equal((await drafts()).length, 1);

      await page.goto(`${fleet.url}/approve/6a1f1f0e-7a5b-4c56-8a9c-0d3c5c0e6f11`);
      await press("Sign in with another account");
      await question.waitFor();
      await editing.getByRole("button", { name: "Save", exact: true }).click();
      await editing.getByRole("button", { name: "Edit", exact: true }).click();
      await editor.fill("A different draft");
      await press("Discard and sign out");
      await page.getByRole("button", { name: "Stay signed in" }).click();
      assert.equal((await drafts()).length, 1);
      await page.goto(address);

      await askToSignOut();
      await press("Keep and sign out");
      await email.fill(owner.email);
      await sessionChanged.waitFor();
      assert.equal((await drafts()).length, 1);
      await page.getByLabel("Password", { exact: true }).fill(owner.password);
      await press("Sign in");
      await page.getByRole("button", { name: "Account menu for E2E owner" }).waitFor();

      await editing.goto(address);
      await editing.getByRole("button", { name: "Continue editing" }).click();
      await editor.waitFor();
      assert.equal(await editor.inputValue(), "A different draft");

      await askToSignOut();
      await press("Discard and sign out");
      await email.waitFor();
      await sessionChanged.waitFor();
      assert.deepEqual(await drafts(), []);
    } finally {
      await other.close();
    }
  },
);

testOwner(
  "[deterministic] an open text file keeps the reader's line when lines change around it",
  async ({ fleet, browser, screen }) => {
    const lines = Array.from({ length: 200 }, (_, index) =>
      index === 99
        ? `Reading 100 ${"is a long paragraph that wraps ".repeat(60)}`
        : `Reading ${index + 1}`,
    );

    const file = "Pump readings.txt";
    await addItem({ fleet, browser, screen }, "Pump readings", { [file]: lines.join("\n") });
    const item = await itemIdFromAddress(browser);
    await expect(screen.getByText("Reading 100", { exact: false }).first()).toBeVisible();

    const placeOfLine = () =>
      browser.evaluate<number>(`(() => {
        const walker = document.createTreeWalker(document.querySelector("[data-text-revision]"), NodeFilter.SHOW_TEXT);
        while (walker.nextNode()) {
          const place = walker.currentNode.data.indexOf("Reading 100 ");
          if (place !== -1) {
            const range = document.createRange();
            range.setStart(walker.currentNode, place);
            range.setEnd(walker.currentNode, place + 1);
            return Math.round(range.getBoundingClientRect().top);
          }
        }
      })()`);

    await browser.evaluate(
      `document.querySelector("[data-text-revision]").closest("[data-link-scroller]").scrollTop = 2200`,
    );
    const before = await placeOfLine();

    const text = [
      ...Array.from({ length: 30 }, () => "Before the first reading"),
      ...lines.slice(0, 100),
      ...lines.slice(130),
      "After the last reading",
    ].join("\n");

    await saveVersion(browser, item, { file, text, after: 1 });
    await expect(screen.getByRole("button", { name: /^Updated by you/ })).toBeVisible();
    await expect(
      screen.getByText("After the last reading", { exact: false }).first(),
    ).toBeVisible();
    assert(Math.abs((await placeOfLine()) - before) <= 2);
  },
);

testOwner(
  "[deterministic] a saved script opens as coloured text, even with a very long line or thousands of lines",
  async ({ fleet, browser, screen }) => {
    const script = [
      "#!/bin/sh",
      "# Rotate the pump logs",
      `# ${"-".repeat(1200)}`,
      "for log in /var/log/pump/*.log; do",
      '  mv "$log" "$log.1"',
      "done",
    ].join("\n");

    const coloured = (name: string) =>
      browser.evaluate<number>(`CSS.highlights.get("code-${name}")?.size ?? 0`);

    await addItem({ fleet, browser, screen }, "Rotate pump logs", { "rotate-logs.sh": script });
    await expect(screen.getByText("Rotate the pump logs", { exact: false })).toBeVisible();
    await expect.poll(() => coloured("comment")).toBe(3);
    await expect.poll(() => coloured("keyword")).toBeGreaterThan(0);

    const long = Array.from(
      { length: 9000 },
      (_, index) => `export const reading${index} = "pump ${index}";`,
    ).join("\n");

    await addItem({ fleet, browser, screen }, "Pump readings module", { "readings.ts": long });
    await expect(screen.getByText("reading0 =", { exact: false })).toBeVisible();
    await expect.poll(() => coloured("keyword")).toBeGreaterThan(9000);
  },
);

testOwner(
  "[deterministic] a CSV file opens as a table whose headings stay in view while it scrolls and sorts",
  async ({ fleet, browser, screen }) => {
    const rows = Array.from(
      { length: 120 },
      (_, index) => `Bed ${index + 1},"Gate, north side",${120 - index}`,
    );

    await addItem({ fleet, browser, screen }, "Watering log", {
      "watering.csv": ["Bed,Spot,Litres", ...rows].join("\n"),
    });
    await expect(screen.getByRole("columnheader", { name: "Litres" })).toBeVisible();
    await expect(screen.getByRole("cell", { name: "Gate, north side" }).first()).toBeVisible();

    const headingBelowTop = () =>
      browser.evaluate<number>(`(() => {
        const scroller = document.querySelector("table").closest("[data-link-scroller]");
        scroller.scrollTop = 1500;
        const heading = document.querySelector("th").getBoundingClientRect();
        return Math.round(heading.top - scroller.getBoundingClientRect().top - scroller.clientTop);
      })()`);

    const scrolledDown = () =>
      browser.evaluate<number>(
        `document.querySelector("table").closest("[data-link-scroller]").scrollTop`,
      );

    await expect.poll(headingBelowTop).toBe(0);
    await screen.getByRole("button", { name: "Litres" }).click();
    await expect(screen.getByRole("row").nth(1)).toContainText("Bed 120");
    await expect.poll(scrolledDown).toBe(0);
    await screen.getByRole("button", { name: "Use the first row as data" }).click();
    await expect(screen.getByRole("columnheader", { name: "Column 3" })).toBeVisible();
    await expect(screen.getByRole("row")).toHaveCount(122);
    await screen.getByRole("button", { name: "Use the first row as headings" }).click();
    await expect(screen.getByRole("columnheader", { name: "Litres" })).toBeVisible();
    await screen.getByRole("button", { name: "Show the text" }).click();
    await expect(screen.getByText('Bed 1,"Gate, north side",120', { exact: false })).toBeVisible();
  },
);

testOwner(
  "[deterministic] a spreadsheet opens as tables, one sheet at a time, and one that can't be read says so",
  async ({ fleet, browser, screen }) => {
    const beds = Array.from({ length: 620 }, (_, index) => [
      `Bed ${index + 1}`,
      "North field",
      String(620 - index),
    ]);

    await addItem({ fleet, browser, screen }, "Planting plan", {
      "planting.xlsx": workbookOf({
        sheets: [
          { name: "Beds", rows: rowsOf([["Bed", "Field", "Seedlings"], ...beds]) },
          { name: "Prices", rows: rowsOf([["Tray of 12", "18.5"]]) },
          { name: "Workings", rows: rowsOf([["Margin", "0.4"]]), state: "hidden" },
        ],
      }),
    });

    const sheets = screen.getByRole("tablist", { name: "Sheets" });

    await expect(sheets.getByRole("tab")).toHaveCount(2);
    await expect(screen.getByRole("columnheader", { name: "Seedlings" })).toBeVisible();
    await expect(screen.getByRole("row")).toHaveCount(501);
    await screen.getByRole("button", { name: "Show more rows" }).click();
    await expect(screen.getByRole("row")).toHaveCount(621);
    await screen.getByRole("button", { name: "Seedlings" }).click();
    await expect(screen.getByRole("row").nth(1)).toContainText("Bed 620");
    await sheets.getByRole("tab", { name: "Prices" }).click();
    await expect(screen.getByRole("columnheader", { name: "Tray of 12" })).toBeVisible();
    await expect(screen.getByRole("row")).toHaveCount(1);
    await screen.getByRole("button", { name: "Use the first row as data" }).click();
    await expect(screen.getByRole("cell", { name: "18.5" })).toBeVisible();
    await sheets.getByRole("tab", { name: "Beds" }).click();
    await expect(screen.getByRole("cell", { name: "Seedlings" })).toBeVisible();

    await addItem({ fleet, browser, screen }, "Torn plan", { "torn.xlsx": "not a spreadsheet" });
    await expect(
      screen.getByText("This file couldn’t be shown. Download it to open it."),
    ).toBeVisible();
    await expect(link(screen, "Download")).toBeVisible();
  },
);

testOwner(
  "[deterministic] a Word document opens as a document with its headings, lists, tables, links and pictures",
  async ({ fleet, browser, screen }) => {
    const row = (...cells: ReadonlyArray<string>) =>
      `<w:tr>${cells.map((cell) => `<w:tc>${paragraph(cell)}</w:tc>`).join("")}</w:tr>`;

    const picture = `<w:r><w:drawing><wp:inline><wp:extent cx="1905000" cy="952500"/><wp:docPr id="1" name="pond" descr="The pond from the jetty"/><a:graphic><a:graphicData><pic:pic><pic:blipFill><a:blip r:embed="pond"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`;

    await addItem({ fleet, browser, screen }, "Pond guide", {
      "pond-guide.docx": wordOf({
        styles: `<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/></w:style>`,
        lists: `<w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:numFmt w:val="decimal"/></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>`,
        links: [
          { id: "notes", type: "hyperlink", target: "https://example.com/pond", outside: true },
          { id: "script", type: "hyperlink", target: "javascript:alert(1)", outside: true },
          { id: "pond", type: "image", target: "media/pond.png" },
        ],
        files: { "word/media/pond.png": dot },
        body: [
          paragraph("Before you start", styled("Heading1")),
          paragraph(
            run("Bring ") +
              run("waders", "<w:b/>") +
              run(" and read the ") +
              `<w:hyperlink r:id="notes">${run("pond notes")}</w:hyperlink>` +
              run(", not the ") +
              `<w:hyperlink r:id="script">${run("old notes")}</w:hyperlink>`,
          ),
          paragraph("Count the frogs", numbered(1)),
          paragraph("Lock the shed", numbered(1)),
          `<w:tbl><w:tr><w:trPr><w:tblHeader/></w:trPr><w:tc>${paragraph("Week")}</w:tc><w:tc>${paragraph("Frogs")}</w:tc></w:tr>${row("One", "14")}</w:tbl>`,
          paragraph(picture),
        ].join(""),
      }),
    });

    await expect(screen.getByRole("heading", { name: "Before you start" })).toBeVisible();
    await expect
      .poll(() => browser.evaluate<string>(`document.querySelector("strong")?.textContent ?? ""`))
      .toBe("waders");
    await expect(screen.getByRole("link", { name: "pond notes" })).toHaveAttribute(
      "href",
      "https://example.com/pond",
    );
    await expect(screen.getByText("old notes", { exact: false })).toBeVisible();
    await expect(screen.getByRole("link", { name: "old notes" })).toHaveCount(0);
    await expect(screen.getByRole("listitem").filter({ hasText: "Lock the shed" })).toBeVisible();
    await expect(screen.getByRole("columnheader", { name: "Frogs" })).toBeVisible();
    await expect(screen.getByRole("cell", { name: "14" })).toBeVisible();
    await expect
      .poll(() =>
        browser.evaluate<number>(
          `document.querySelector('img[alt="The pond from the jetty"]')?.naturalWidth ?? 0`,
        ),
      )
      .toBe(1);
    await expect(link(screen, "Download")).toBeVisible();

    await addItem({ fleet, browser, screen }, "Torn guide", { "torn.docx": "not a document" });
    await expect(
      screen.getByText("This file couldn’t be shown. Download it to open it."),
    ).toBeVisible();
  },
);

function wavOfSeconds(seconds: number) {
  const rate = 8000;
  const samples = rate * seconds;
  const wav = Buffer.alloc(44 + samples, 128);

  wav.write("RIFF", 0, "latin1");
  wav.writeUInt32LE(36 + samples, 4);
  wav.write("WAVEfmt ", 8, "latin1");
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(rate, 24);
  wav.writeUInt32LE(rate, 28);
  wav.writeUInt16LE(1, 32);
  wav.writeUInt16LE(8, 34);
  wav.write("data", 36, "latin1");
  wav.writeUInt32LE(samples, 40);

  return wav;
}

testOwner(
  "[deterministic] a saved recording plays on its page, and one the browser can't read says so",
  async ({ fleet, browser, screen }) => {
    await addItem({ fleet, browser, screen }, "Pump hum", { "pump-hum.wav": wavOfSeconds(2) });

    await expect
      .poll(() => browser.evaluate<number>(`document.querySelector("audio")?.duration ?? 0`))
      .toBe(2);
    await expect
      .poll(() =>
        browser.evaluate<boolean>(
          `(({ top, bottom }) => top >= 0 && bottom <= innerHeight)(document.querySelector("audio").getBoundingClientRect())`,
        ),
      )
      .toBe(true);
    await browser.evaluate(`document.querySelector("audio").currentTime = 1.5`);
    await expect
      .poll(() => browser.evaluate<number>(`document.querySelector("audio").currentTime`))
      .toBe(1.5);

    await addItem({ fleet, browser, screen }, "Broken chime", { "chime.mp3": "not a recording" });
    await expect(screen.getByText("This file couldn’t be played.", { exact: false })).toBeVisible();
  },
);

async function startOtherSite() {
  const requests: string[] = [];

  const server = createServer(({ url = "" }, response) => {
    requests.push(url);
    response.end("Reached.");
  }).listen(0, "127.0.0.1");

  await once(server, "listening");
  const address = server.address();
  assert(address !== null && !Predicate.isString(address));

  return { url: `http://127.0.0.1:${address.port}`, requests, close: () => server.close() };
}

const modelCorners = new Uint8Array(new Float32Array([0, 0, 0, 10, 0, 0, 0, 20, 0]).buffer);

const sceneOf = (buffer: { readonly uri?: string }, picture: string) =>
  JSON.stringify({
    asset: { version: "2.0" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, material: 0 }] }],
    materials: [{ pbrMetallicRoughness: { baseColorTexture: { index: 0 } } }],
    textures: [{ source: 0 }],
    images: [{ uri: picture }],
    buffers: [{ byteLength: modelCorners.byteLength, ...buffer }],
    bufferViews: [{ buffer: 0, byteLength: modelCorners.byteLength }],
    accessors: [
      {
        bufferView: 0,
        componentType: 5126,
        count: 3,
        type: "VEC3",
        min: [0, 0, 0],
        max: [10, 20, 0],
      },
    ],
  });

function glbOf(scene: string) {
  const words = Buffer.from(scene.padEnd(Math.ceil(scene.length / 4) * 4));
  const header = Buffer.alloc(20);
  const body = Buffer.alloc(8);

  header.writeUInt32LE(0x46546c67, 0);
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(28 + words.byteLength + modelCorners.byteLength, 8);
  header.writeUInt32LE(words.byteLength, 12);
  header.writeUInt32LE(0x4e4f534a, 16);
  body.writeUInt32LE(modelCorners.byteLength, 0);
  body.writeUInt32LE(0x004e4942, 4);

  return Buffer.concat([header, words, body, modelCorners]);
}

testOwner(
  "[deterministic] OBJ, GLB and glTF models show upright, and none of them can reach other sites",
  async ({ fleet, browser, screen }) => {
    const otherSite = await startOtherSite();
    const shown = (title: string) => screen.getByRole("img", { name: `${title}, 10 × 0 × 20` });

    try {
      await addItem({ fleet, browser, screen }, "Pump cover", {
        "cover.obj": `mtllib ${otherSite.url}/cover.mtl\nv 0 0 0\nv 10 0 0\nv 0 20 0\nf 1 2 3\n`,
      });
      await expect(shown("Pump cover.obj")).toBeVisible();

      await addItem({ fleet, browser, screen }, "Pump clip", {
        "clip.glb": glbOf(sceneOf({}, `${otherSite.url}/clip.png`)),
      });
      await expect(shown("Pump clip.glb")).toBeVisible();

      await addItem({ fleet, browser, screen }, "Pump foot", {
        "foot.bin": modelCorners,
        "foot.gltf": sceneOf({ uri: "foot.bin" }, `${otherSite.url}/foot.png`),
      });
      await screen.getByRole("button", { name: /^foot\.gltf/ }).click();
      await expect(shown("Pump foot")).toBeVisible();

      await addItem({ fleet, browser, screen }, "Pump hose", {
        "hose.gltf": sceneOf({ uri: `${otherSite.url}/hose.bin` }, "hose.png"),
      });
      await expect(
        screen.getByText("This model needs files that aren’t saved with it.", { exact: false }),
      ).toBeVisible();

      assert.deepEqual(otherSite.requests, []);
    } finally {
      otherSite.close();
    }
  },
);

testOwner(
  "[deterministic] a saved document draws its diagrams, and they can't reach other sites",
  async ({ fleet, browser, screen }) => {
    const otherSite = await startOtherSite();

    try {
      await addItem({ fleet, browser, screen }, "Pump diagrams", {
        "diagrams.md": [
          `\`\`\`mermaid
%%{init: {"securityLevel": "loose", "themeCSS": "@import url(${otherSite.url}/css); * { background: url(${otherSite.url}/fill) }"}}%%
flowchart LR
  accTitle: From the dam to the tank
  Dam["Dam <img src='${otherSite.url}/label'>"] --> Tank
  click Dam "${otherSite.url}/click"
\`\`\``,
          "```mermaid\nflowchart LR\n  Dam --> --> Tank\n```",
        ].join("\n\n"),
      });

      const drawn = screen.getByRole("img", { name: "Diagram: From the dam to the tank" });
      await expect(drawn).toBeVisible();

      const width = await browser.evaluate<number>(`(async () => {
        const drawn = Array.from(document.querySelectorAll('img[alt^="Diagram"]'));
        await Promise.all(drawn.map((picture) => picture.decode()));

        return Math.min(...drawn.map(({ naturalWidth }) => naturalWidth));
      })()`);

      assert(width > 0);
      await drawn.click();
      assert.deepEqual(otherSite.requests, []);

      await expect(screen.getByText(/Dam --> --> Tank/)).toBeVisible();
      await expect(screen.getByText("Couldn’t draw this diagram")).toBeVisible();

      await button(screen, "Show source").click();
      await expect(screen.getByText(/accTitle: From the dam/)).toBeVisible();
      await expect(drawn).toBeHidden();
    } finally {
      otherSite.close();
    }
  },
);

testOwner(
  "[deterministic] a list draws the picture of a model's new version, and a phone leaves it to the item's page",
  async ({ fleet, browser, screen }) => {
    const lid = (width: number) => `v 0 0 0\nv ${width} 0 0\nv 0 20 0\nf 1 2 3\n`;

    await addItem({ fleet, browser, screen }, "Pump lid", { "Pump lid.obj": lid(10) });
    await expect(screen.getByRole("img", { name: "Pump lid.obj, 10 × 0 × 20" })).toBeVisible();
    const item = await itemIdFromAddress(browser);

    const picture = (version: number) =>
      browser.evaluate<string>(`fetch("/library-previews/${item}/${version}").then(
        async (response) => response.ok ? new Uint8Array(await response.arrayBuffer()).join() : "none",
      )`);

    const listed = () =>
      browser.evaluate<ReadonlyArray<string>>(`Array.from(
        document.querySelectorAll('a[href="/library/${item}"] img'),
        ({ src }) => new URL(src).pathname,
      )`);

    await expect.poll(() => picture(1)).not.toBe("none");
    await saveVersion(browser, item, { file: "Pump lid.obj", text: lid(30), after: 1 });
    assert.equal(await picture(2), "none");

    await browser.goto(`${fleet.url}/library`);
    await expect(link(screen, "Pump lid")).toBeVisible();

    if (await browser.evaluate<boolean>(`matchMedia("(width < 47rem)").matches`)) {
      assert.deepEqual(await listed(), []);
      assert.equal(await picture(2), "none");

      await link(screen, "Pump lid").click();
      await expect(screen.getByRole("img", { name: "Pump lid.obj, 30 × 0 × 20" })).toBeVisible();
      await expect.poll(() => picture(2)).not.toBe("none");
    } else {
      await chooseLayout(screen, "Big grid");
      await expect.poll(listed).toEqual([`/library-previews/${item}/2`]);
    }

    assert.notEqual(await picture(2), await picture(1));
  },
);

const intrusion = (otherSite: string) => `
const blocked = (name, attempt) => {
  try {
    return attempt() ? name + " open" : name + " blocked";
  } catch {
    return name + " blocked";
  }
};

const results = [
  blocked("cookies", () => document.cookie !== undefined),
  blocked("storage", () => localStorage.getItem("dashboard-only")),
  blocked("session storage", () => sessionStorage),
  blocked("dashboard", () => parent.document),
  blocked("window", () => window.open("${otherSite}/opened")),
];

try {
  top.location = "${otherSite}/dashboard";
} catch {}

new Image().src = "${otherSite}/image";

const read = (address, options) => fetch(address, options).then(({ ok }) => ok, () => false);

Promise.all([read("${otherSite}/fetch"), read("/auth/session", { credentials: "include" }), read("flow.txt")]).then(
  ([other, hub, own]) => {
    results.push("other site " + (other ? "open" : "blocked"));
    results.push("hub " + (hub ? "open" : "blocked"));
    results.push("own file " + (own ? "open" : "blocked"));
    document.querySelector("h1").textContent = results.join(", ");
  },
);
`;

testOwner(
  "[deterministic] a checklist left open on another device cannot overwrite a newer tick",
  async ({ fleet, browser, screen }) => {
    await addItem({ fleet, browser, screen }, "Pump checks", {
      "index.html": `<label><input type="checkbox">Primed</label>
        <label><input type="checkbox">Tested</label><output></output>
        <script>
          const boxes = [...document.querySelectorAll("input")];
          const ticks = JSON.parse(localStorage.getItem("ticks") ?? "[]");
          boxes.forEach((box, index) => box.checked = ticks[index]);
          document.onchange = () => {
            localStorage.setItem("ticks", JSON.stringify(boxes.map(box => box.checked)));
            if (!boxes[0].checked) location.href = "?next";
          };
          document.querySelector("output").textContent = location.search === "?next" ? "Next" : "Ready";
        </script>`,
    });
    await button(screen, "Enable scripts").click();
    const frame = "iframe[title='Pump checks.html: Pump checks.html']";
    const checklist = browser.frameLocator(frame);
    await expect(checklist.getByRole("status")).toHaveText("Ready");

    const other = await chromium.launch();

    try {
      const phone = await other.newPage({ viewport: { width: 390, height: 844 } });
      await phone.context().addCookies(await browser.cookies(fleet.url));
      await phone.goto(await browser.url());

      const saved = phone.waitForResponse(
        (response) => response.request().postData()?.includes("SavePageStorage") === true,
      );

      await phone.frameLocator(frame).getByRole("checkbox", { name: "Primed" }).check();
      await saved;
    } finally {
      await other.close();
    }

    const primed = checklist.getByRole("checkbox", { name: "Primed" });
    const tested = checklist.getByRole("checkbox", { name: "Tested" });
    await tested.click();
    await expect(checklist.getByRole("status")).toHaveText("Next");
    await expect(screen.getByRole("alert")).toContainText("changed elsewhere");
    await button(screen, "Load latest").click();
    await expect(checklist.getByRole("status")).toHaveText("Ready");
    await expect(screen.getByRole("alert")).toHaveCount(0);
    await expect(primed).toBeChecked();
    await expect(tested).not.toBeChecked();

    const saved = browser.waitForResponse(
      ({ request }) => request.postData?.includes("SavePageStorage") === true,
    );

    await tested.click();
    await saved;
    await browser.reload();
    await expect(primed).toBeChecked();
    await expect(tested).toBeChecked();
  },
);

testOwner(
  "[deterministic] Previous and Next step through files in Recent past a kept folder",
  async ({ fleet, browser, screen }) => {
    await addItem({ fleet, browser, screen }, "Pump notes", { "notes.md": "Prime the pump." });
    await addItem({ fleet, browser, screen }, "Field guide", {
      "index.html": "<h1>Overview</h1>",
      "map.html": "<h1>Map</h1>",
    });
    await addItem({ fleet, browser, screen }, "Pump plan", { "plan.md": "Fit the lid." });
    await browser.goto(`${fleet.url}/library`);
    await link(screen, "Pump plan").click();
    await link(screen, "Next item").click();
    await expect(screen.getByRole("heading", { name: "Pump notes" })).toBeVisible();
    await link(screen, "Previous item").click();
    await expect(screen.getByRole("heading", { name: "Pump plan" })).toBeVisible();
  },
);

testOwner(
  "[deterministic] a website keeps its old opening page and warns before deleting that file for good",
  async ({ fleet, browser, screen }) => {
    await addItem({ fleet, browser, screen }, "Field guide", {
      "index.html": "<h1>Overview</h1>",
      "map.html": "<h1>Trail map</h1>",
    });
    const item = await itemIdFromAddress(browser);
    const page = browser.frameLocator("iframe[title^='Field guide:']").getByRole("heading");
    await expect(page).toHaveText("Overview");

    await browser.goto(`${fleet.url}/library`);
    await button(screen, "Actions for Field guide").click();
    await screen.getByRole("menuitem", { name: "Edit", exact: true }).click();
    const dialog = screen.getByRole("dialog");
    await dialog.getByRole("combobox", { name: "Opens to" }).selectOption({ label: "map.html" });
    await dialog.getByRole("button", { name: "Save", exact: true }).click();
    await expect(dialog).toBeHidden();
    await link(screen, "Field guide").click();
    await expect(page).toHaveText("Trail map");
    await browser.goto(`${fleet.url}/library/${item}/versions/1`);
    await expect(page).toHaveText("Overview");

    await browser.goto(`${fleet.url}/library/${item}`);
    await link(screen, "Files").click();
    await button(screen, "Actions for index.html").click();
    await screen.getByRole("menuitem", { name: "Move to Trash" }).click();
    await expect(link(screen, "index.html")).toBeHidden();
    await browser.goto(`${fleet.url}/library?browse=trash`);

    const erase = async () => {
      await button(screen, "Actions for index").click();
      await screen.getByRole("menuitem", { name: "Delete permanently" }).click();
    };

    await erase();
    await expect(dialog).toContainText("earlier versions of websites or folders");
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toBeHidden();
    await expect(link(screen, "index")).toBeVisible();

    await erase();
    await dialog.getByRole("button", { name: "Delete permanently" }).click();
    await expect(screen.getByText("No deleted items or versions.")).toBeVisible();
  },
);

testOwner(
  "[deterministic] a saved web page shows with its own files, and can't reach the dashboard or another site",
  async ({ fleet, browser, screen }) => {
    const checklist = `<label><input type="checkbox">Primed</label>
      <script>
        const box = document.querySelector("input");
        box.checked = localStorage.hasOwnProperty("primed") &&
          Object.keys(localStorage).includes("primed") && localStorage.primed === "yes";
        box.onchange = () => localStorage.setItem("primed", box.checked ? "yes" : "no");
      </script>`;

    const otherSite = await startOtherSite();

    try {
      await addItem({ fleet, browser, screen }, "Pump site", {
        "index.html": `<!doctype html><link rel="stylesheet" href="site.css">
          <h1>Pumps</h1><img alt="Pump" src="pump.svg"><img alt="Tracker" src="${otherSite.url}/tracker">
          <p class="styled">Not styled</p>
          <button onclick="for (let i = 0; i < 100; i++) localStorage.step = i; location.href = 'about.html'">Next step</button>
          <a href="about.html">About</a> <a href="flow.txt">Flow</a> <a href="${otherSite.url}/link">The maker</a>
          ${checklist}<script src="app.js"></script>`,
        "about.html": `<h1>About</h1><script>document.querySelector("h1").textContent = "Step " + localStorage.step;</script>`,
        "site.css": ".styled { display: none }",
        "pump.svg": `<svg xmlns="http://www.w3.org/2000/svg" width="40" height="30"><rect width="40" height="30"/></svg>`,
        "flow.txt": "40 metres",
        "app.js": intrusion(otherSite.url),
      });
      const address = await browser.url();

      await screen.getByRole("button", { name: /^index\.html/ }).click();
      const page = browser.frameLocator("iframe[title='Pump site: index.html']");
      const heading = page.getByRole("heading");
      await expect(heading).toHaveText("Pumps");
      await expect(page.getByRole("img", { name: "Pump" })).toBeVisible();
      await expect(page.getByText("Not styled")).toBeHidden();

      await page.getByRole("link", { name: "Flow" }).click();
      await expect(page.getByText("40 metres")).toBeVisible();
      await browser.reload();

      await page.getByRole("link", { name: "About" }).click();
      await expect(heading).toHaveText("About");

      const sentinel = await browser.evaluate(() => {
        localStorage.setItem("dashboard-only", "private");

        return localStorage.getItem("dashboard-only");
      });

      assert.equal(sentinel, "private");
      await button(screen, "Enable scripts").click();
      await expect(heading).toHaveText(
        "cookies blocked, storage blocked, session storage blocked, dashboard blocked, window blocked, other site blocked, hub blocked, own file open",
      );
      await expect(button(screen, "Enable scripts")).toBeHidden();
      const box = page.getByRole("checkbox", { name: "Primed" });
      await expect(box).not.toBeChecked();

      const saved = browser.waitForResponse(
        ({ request }) => request.postData?.includes("SavePageStorage") === true,
      );

      await box.click();
      await saved;
      await browser.reload();
      await expect(box).toBeChecked();
      assert.equal(await browser.evaluate(() => localStorage.getItem("primed")), null);

      let release = Promise.withResolvers<void>();
      const client = /\/client\/$/;
      await browser.route(client, async (route) => {
        if (route.request.postData?.includes("SavePageStorage")) {
          await release.promise;
        }

        await route.continue();
      });

      const lastSave = browser.waitForResponse(
        ({ request }) =>
          request.postData?.includes("SavePageStorage") === true &&
          request.postData.includes('"value":"yes"'),
      );

      try {
        await box.click();
        await box.click();
        await page.getByRole("link", { name: "The maker" }).click();
        await button(screen, "Back to the page").click();
        await expect(page.getByRole("status")).toHaveText("Loading page…");
      } finally {
        release.resolve();
      }

      await lastSave;
      await expect(heading).toContainText("own file open");
      await expect(box).toBeChecked();

      assert.deepEqual(otherSite.requests, []);
      assert.equal(new URL(await browser.url()).pathname, new URL(address).pathname);

      release = Promise.withResolvers<void>();

      try {
        await box.click();
        await page.getByRole("link", { name: "About" }).click();
        await expect(page.getByRole("status")).toHaveText("Loading page…");
        const returning = browser.waitForResponse(/\/index\.html$/);
        await browser.evaluate("history.back()");
        await returning;
        await expect(page.getByRole("status")).toHaveText("Loading page…");
      } finally {
        release.resolve();
      }

      await expect(heading).toContainText("own file open");
      await expect(box).not.toBeChecked();
      await browser.unroute(client);
      await box.click();
      await page.getByRole("button", { name: "Next step" }).click();
      await expect(heading).toHaveText("Step 99");

      const item = await itemIdFromAddress(browser);
      await saveVersion(browser, item, {
        file: "index.html",
        text: `<!-- Version 2 -->
          <!doctype html><h1>New pumps</h1>${checklist}
          <script>if (document.compatMode !== "CSS1Compat") document.querySelector("h1").textContent = "Quirks";</script>
          <button onclick="localStorage.count = Number(localStorage.count ?? 0) + 1; location.reload()">Count</button>
          <output></output>
          <script>
            localStorage.visits = Number(localStorage.visits ?? 0) + 1;
            document.querySelector("output").textContent = "Count " + (localStorage.count ?? 0) + ", visit " + localStorage.visits;
          </script>
          <button onclick="try { localStorage.extra = 'x'.repeat(33000) } catch (error) { this.textContent = error.name }">Fill storage</button>`,
        after: 1,
      });
      await expect(heading).toHaveText("New pumps");
      await expect(box).toBeChecked();

      for (let count = 1; count <= 5; count++) {
        await page.getByRole("button", { name: "Count" }).click();
        await expect(page.getByRole("status")).toHaveText(`Count ${count}, visit ${count + 1}`);
      }

      await page.getByRole("button", { name: "Fill storage" }).click();
      await expect(page.getByRole("button", { name: "QuotaExceededError" })).toBeVisible();
      await expect(screen.getByText(/Your change wasn’t saved/)).toBeVisible();

      await browser.goto(`${fleet.url}/account`);
      const setting = screen.getByRole("switch", { name: "Run scripts in Library pages" });
      await expect(setting).toBeChecked();
      await setting.click();
      await expect(screen.getByText("Saved", { exact: true })).toBeVisible();
      await browser.goto(address);
      await expect(heading).toHaveText("New pumps");
      await expect(box).not.toBeChecked();
      await expect(button(screen, "Enable scripts")).toBeVisible();
    } finally {
      otherSite.close();
    }
  },
);

testOwner(
  "[deterministic] choosing versions to compare keeps your place in the page",
  async ({ fleet, browser, screen }) => {
    const file = "Priming notes.md";
    await addItem({ fleet, browser, screen }, "Priming notes", { [file]: "Use clean water.\n" });
    const item = await itemIdFromAddress(browser);
    await saveVersion(browser, item, { file, text: "Use cold water.\n", after: 1 });
    await saveVersion(browser, item, { file, text: "Use cold tank water.\n", after: 2 });

    await browser.goto(`${fleet.url}/library/${item}`);
    await screen.getByRole("button", { name: "History" }).click();
    await link(screen, "Compare version 2 with version 3").click();
    await expect(screen.getByRole("heading", { name: "Compare versions" })).toBeFocused();
    await expect(screen.getByText("tank", { exact: true })).toBeVisible();

    const from = screen.getByRole("combobox", { name: "From" });
    await from.focus();
    await from.selectOption({ value: "1" });

    await expect(screen.getByText("clean", { exact: true })).toBeVisible();
    await expect(from).toBeFocused();
    assert.match(await browser.url(), /\/compare\?from=1&to=3$/u);
  },
);

testOwner(
  "[deterministic] going back from a file returns to the same place in a long Library folder",
  async ({ fleet, browser, screen }) => {
    await browser.goto(`${fleet.url}/library?browse=folders`);
    await button(screen, "Add").click();
    await button(screen, "New folder").click();
    const dialog = screen.getByRole("dialog");
    await dialog.getByRole("textbox", { name: "Name", exact: true }).fill("Tide records");
    await dialog.getByRole("button", { name: "Create folder" }).click();
    await expect(dialog).toBeHidden();
    await button(screen, "Actions for Tide records").click();
    await screen.getByRole("menuitem", { name: "Open folder" }).click();
    await expect(screen.getByRole("heading", { name: "Tide records" })).toBeVisible();
    const folder = await browser.url();

    const files = Array.from({ length: 250 }, (_, index) => {
      const file = path.join(fleet.directory, `Tide ${String(index + 1).padStart(3, "0")}.md`);
      writeFileSync(file, `High tide ${index + 1}`);

      return file;
    });

    await button(screen, "Add").click();
    await button(screen, "Upload files").click();
    await dialog.getByLabel("Choose files").setInputFiles(files);
    await dialog.getByRole("button", { name: "Upload files", exact: true }).click();
    await expect(dialog).toBeHidden({ timeout: 60_000 });

    for (const layout of ["Regular", "Big grid"]) {
      await browser.goto(folder);
      await chooseLayout(screen, layout);
      const far = link(screen, "Tide 230");

      await expect(async () => {
        await browser.evaluate("window.scrollTo(0, document.documentElement.scrollHeight)");
        await expect(far).toBeVisible({ timeout: 500 });
      }).toPass({ timeout: 30_000 });
      await far.click();
      await expect(screen.getByRole("heading", { name: "Tide 230" })).toBeVisible();
      await browser.back();
      await expect(far).toBeInViewport();
    }
  },
);
