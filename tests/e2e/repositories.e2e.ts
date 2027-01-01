import { readFileSync, existsSync } from "node:fs";
import path from "node:path";

import { test } from "@e2e-dev/web";
import { expect } from "e2e";

import { fleetDirectory } from "../../tools/e2e/fleetDirectory.ts";
import { fixturePaths, git, workingTreeChanges } from "../../tools/e2e/repositories.ts";
import {
  actionConfirmation,
  actionResult,
  cleanupEntry,
  notificationGapAbove,
  pickEntryAction,
  selectedWorkingTree,
  stateFilter,
  switchBranch,
} from "./testFleet.ts";
import { createProject, linkRepository, projectReposTab, testOwner } from "./testOwner.ts";

const fixtures = fixturePaths(fleetDirectory());

test("[deterministic] the grid remembers a hidden summary and keeps its place when it reopens", async ({
  app,
  screen,
  browser,
}) => {
  await browser.setViewport({ width: 1100, height: 520 });
  await app.open("/repos/grid");
  const toggle = screen.getByRole("button", { name: "Summary", exact: true });
  const summary = screen.getByRole("heading", { name: "Summary", exact: true });
  await expect(summary).toBeVisible();
  await toggle.click();
  await expect(summary).toBeHidden();
  await browser.reload();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(summary).toBeHidden();

  const top = () =>
    browser.evaluate<number>("document.querySelector('[data-preview-grid]').scrollTop");

  await browser.evaluate("document.querySelector('[data-preview-grid]').scrollTop = 90");
  await expect.poll(top).toBe(90);

  const rowPosition = () =>
    browser.evaluate<number>(
      "document.querySelectorAll('th[scope=row]')[4].getBoundingClientRect().top",
    );

  const before = await rowPosition();
  await toggle.press("Enter");
  await expect(summary).toBeVisible();
  await expect
    .poll(() => browser.evaluate<boolean>("!!document.querySelector('[data-compact]')"))
    .toBe(true);
  await expect.poll(top).toBe(90);
  await expect.poll(rowPosition).toBe(before);
});

test("[deterministic] compact machine headings hide all device icons when only one fits", async ({
  app,
  browser,
}) => {
  const visibleIcons = () =>
    browser.evaluate<number>(
      `[...document.querySelectorAll("[data-compact] thead button :is(svg, img)")].filter(icon => icon.getClientRects().length).length`,
    );

  await browser.setViewport({ width: 1176, height: 720 });
  await app.open("/repos/grid");
  await expect.poll(visibleIcons).toBe(2);
  await browser.setViewport({ width: 1058, height: 720 });
  await expect.poll(visibleIcons).toBe(0);
  await browser.setViewport({ width: 1176, height: 720 });
  await expect.poll(visibleIcons).toBe(2);
});

test("[deterministic] search and changes filters show the matching repositories", async ({
  app,
  screen,
  browser,
}) => {
  await app.open("/repos/grid");
  const table = screen.getByRole("table");

  await expect(table).toContainText("clean-project");
  await screen.getByRole("heading", { name: "Repos", exact: true }).press("/");
  await screen.getByRole("searchbox", { name: "Search repositories" }).fill("dirty-project");
  await expect(table.getByRole("row")).toHaveCount(2);
  await expect(table.getByRole("row", { name: /dirty-project/ })).toBeVisible();
  await screen.getByRole("button", { name: "Clear the search" }).click();
  await browser.keyboard.press("Escape");

  const hasChanges = await stateFilter(screen, "Has changes");
  await screen.getByRole("button", { name: "View options" }).click();
  await expect(screen.getByRole("dialog", { name: "View options" })).toBeVisible();
  await browser.keyboard.press("Escape");
  await expect(screen.getByRole("dialog", { name: "View options" })).toBeHidden();
  await expect(screen.getByRole("button", { name: "View options" })).toBeFocused();
  await expect(screen.getByRole("button", { name: "Filters", expanded: true })).toBeVisible();
  await hasChanges.press("Space");
  await expect(hasChanges).toHaveAttribute("aria-pressed", "true");
  await browser.keyboard.press("Escape");
  await expect(
    screen.getByRole("button", { name: "Filters, 1 active", expanded: false }),
  ).toBeFocused();
  await expect(table.getByRole("row", { name: /dirty-project/ })).toBeVisible();
  await expect(table.getByRole("row", { name: /^archive-project / })).toBeVisible();
  await expect(table.getByRole("row", { name: /clean-project/ })).toHaveCount(0);
  await expect(table.getByRole("row", { name: /pull-project/ })).toHaveCount(0);
});

test("[deterministic] closing a checkout restores the filtered grid and Back skips the closed checkout", async ({
  app,
  browser,
  screen,
}) => {
  await browser.setViewport({ width: 1440, height: 900 });
  await app.open("/fleet");
  await expect(screen.getByRole("heading", { name: "Fleet", exact: true })).toBeVisible();
  await app.open("/repos/grid");

  const checkout = (name: string) =>
    screen.getByRole("row").filter({ hasText: name }).getByRole("button", { name: /main/ });

  await checkout("clean-project").click();
  await expect(screen.getByRole("heading", { name: /^clean-project/ })).toBeVisible();
  await expect(checkout("clean-project")).toBeHidden();
  await screen.getByRole("button", { name: "Close", exact: true }).click();
  await expect(checkout("clean-project")).toBeFocused();
  await screen.getByRole("button", { name: "Search repositories" }).click();
  await screen.getByRole("searchbox", { name: "Search repositories" }).fill("dirty-project");
  await checkout("dirty-project").click();
  await expect(screen.getByRole("heading", { name: /^dirty-project/ })).toBeVisible();
  await screen.getByRole("button", { name: "Close", exact: true }).click();
  await expect(checkout("dirty-project")).toBeFocused();
  await expect(browser).toHaveURL(/\/repos\/grid\?q=dirty-project$/);
  await browser.back();
  await expect(screen.getByRole("heading", { name: "Fleet", exact: true })).toBeVisible();
});

test("[deterministic] arrow keys move between grid cells after closing a repository menu", async ({
  app,
  screen,
  browser,
}) => {
  await app.open("/repos/grid");

  const repository = screen
    .getByRole("rowheader")
    .getByRole("button", { name: "clean-project", exact: true });

  const checkout = screen
    .getByRole("row")
    .filter({ has: repository })
    .getByRole("cell")
    .first()
    .getByRole("button");

  await repository.secondaryTap();
  await expect(screen.getByRole("menuitem", { name: "Pin to top" })).toBeVisible();
  await browser.keyboard.press("Escape");
  await expect(repository).toBeFocused();
  await browser.keyboard.press("ArrowRight");
  await expect(checkout).toBeFocused();
  await browser.keyboard.press("ArrowLeft");
  await expect(repository).toBeFocused();
});

test("[deterministic] a repository joins a group from its menu and leaves it when dragged to the top", async ({
  app,
  screen,
}) => {
  await app.open("/repos/grid");
  const table = screen.getByRole("table");
  const repository = table.getByRole("button", { name: /^clean-project/ }).first();

  const group = table
    .getByRole("rowgroup")
    .filter({ has: screen.getByRole("button", { name: /^Water works/ }) });

  const heading = group.getByRole("button", { name: /^Water works/ });

  await repository.press("Shift+F10");
  await screen.getByRole("menuitem", { name: "New group…" }).click();
  const dialog = screen.getByRole("dialog", { name: "New group" });
  await dialog.getByRole("textbox", { name: "Name" }).fill("Water works");
  await dialog.getByRole("textbox", { name: "Name" }).press("Enter");
  await expect(dialog).toBeHidden();
  await expect(group.getByRole("button", { name: /^Water works\s*1 repository$/ })).toBeVisible();
  await expect(group.getByRole("button", { name: /^clean-project/ }).first()).toBeVisible();
  await expect(group.getByRole("button", { name: "Actions for clean-project" })).toBeFocused();

  await repository.dragTo(table.getByRole("columnheader").first());

  const pinned = table
    .getByRole("rowgroup")
    .filter({ has: screen.getByRole("button", { name: /^Pinned/ }) });

  await expect(pinned.getByRole("button", { name: /^clean-project/ }).first()).toBeVisible();

  await repository.press("Shift+F10");
  await screen.getByRole("menuitem", { name: "Unpin" }).click();
  await expect(pinned).toBeHidden();

  await heading.press("Shift+F10");
  await screen.getByRole("menuitem", { name: "Delete group…" }).click();
  await screen.getByRole("dialog").getByRole("button", { name: "Delete group" }).click();
  await expect(group).toBeHidden();
  await expect(repository).toBeVisible();
});

test("[deterministic] Escape leaves the checkout and restores the grid", async ({
  app,
  browser,
  screen,
}) => {
  await browser.setViewport({ width: 1440, height: 900 });
  await app.open("/repos/grid");
  await stateFilter(screen, "Has changes");
  await screen
    .getByRole("row", { name: /clean-project/ })
    .getByRole("button", { name: /main/ })
    .click();
  await screen.getByRole("button", { name: "Close", exact: true }).press("Escape");
  await expect(screen.getByRole("button", { name: "Close", exact: true })).toBeHidden();

  const filters = screen.getByRole("button", { name: "Filters", exact: true });

  await expect(screen.getByRole("row", { name: /clean-project/ })).toBeVisible();
  await expect(filters).toHaveAttribute("aria-expanded", "false");
});

test("[deterministic] switch a clean checkout through the dashboard", async ({ app, screen }) => {
  await app.open("/repos/grid");
  await screen
    .getByRole("row", { name: /clean-project/ })
    .getByRole("button", { name: /main/ })
    .click();
  await switchBranch(screen, "feature/e2e");
  await expect(selectedWorkingTree(screen, "feature/e2e")).toBeVisible();
  await expect.poll(() => git(fixtures.clean, "branch", "--show-current")).toBe("feature/e2e");
  await expect.poll(() => workingTreeChanges(fixtures.clean)).toBe("");
});

test("[deterministic] switching a dirty checkout preserves the changes in a stash", async ({
  app,
  screen,
}) => {
  await app.open("/repos/grid");
  await screen
    .getByRole("row", { name: /dirty-switch-project/ })
    .getByRole("button", { name: /main/ })
    .click();
  await switchBranch(screen, "feature/e2e");
  const dialog = await actionConfirmation(screen, "Switch to feature/e2e?");

  await expect(dialog.getByRole("radio", { name: /Stash them/ })).toBeChecked();
  await dialog.getByRole("button", { name: "Stash and switch" }).click();
  await expect(dialog).toBeHidden();
  await expect(selectedWorkingTree(screen, "feature/e2e")).toBeVisible();
  await expect
    .poll(() => git(fixtures.dirtySwitch, "branch", "--show-current"))
    .toBe("feature/e2e");
  await expect
    .poll(() => git(fixtures.dirtySwitch, "show", "stash@{0}:README.md"))
    .toBe("Uncommitted fixture changes");
  await expect.poll(() => workingTreeChanges(fixtures.dirtySwitch)).toBe("");
});

test("[deterministic] switching can discard the changes into the trash instead", async ({
  app,
  screen,
}) => {
  await app.open("/repos/grid");
  await screen
    .getByRole("row", { name: /discard-switch-project/ })
    .getByRole("button", { name: /main/ })
    .click();
  await switchBranch(screen, "feature/e2e");
  const dialog = await actionConfirmation(screen, "Switch to feature/e2e?");

  await dialog.getByRole("radio", { name: /Discard them/ }).check();
  await expect(dialog).toContainText("go to the Trash");
  await dialog.getByRole("button", { name: "Discard and switch" }).click();
  await expect(dialog).toBeHidden();
  await expect
    .poll(() => git(fixtures.discardSwitch, "branch", "--show-current"))
    .toBe("feature/e2e");
  await expect.poll(() => git(fixtures.discardSwitch, "stash", "list")).toBe("");
  await expect.poll(() => workingTreeChanges(fixtures.discardSwitch)).toBe("");
  await expect
    .poll(() =>
      git(fixtures.discardSwitch, "for-each-ref", "--format=%(refname)", "refs/fleetfrog/stashes"),
    )
    .toMatch(/^refs\/fleetfrog\/stashes\//);
});

test("[deterministic] pull fast-forwards from a local bare remote", async ({ app, screen }) => {
  await app.open("/repos/grid");
  await screen
    .getByRole("row", { name: /pull-project/ })
    .getByRole("button", { name: /main/ })
    .click();
  await screen
    .getByRole("region", { name: "Actions", exact: true })
    .getByRole("button", { name: "Pull", exact: true })
    .click();
  await expect(actionResult(screen, "Pull pull-project")).toContainText("Pulled 1 commit");
  await expect
    .poll(() => readFileSync(path.join(fixtures.pull, "README.md"), "utf8"))
    .toBe("Pulled from the local remote\n");
  await expect
    .poll(() => git(fixtures.pull, "rev-parse", "HEAD"))
    .toBe(git(fixtures.pull, "rev-parse", "origin/main"));
});

test("[deterministic] archive and unarchive preserve files and repair linked worktrees", async ({
  app,
  browser,
  screen,
}) => {
  await app.open("/repos/grid");
  await screen
    .getByRole("row", { name: /^archive-project / })
    .getByRole("button", { name: /main/ })
    .click();
  await screen.getByRole("button", { name: "More actions for this checkout" }).click();
  await screen.getByRole("button", { name: "Archive…", exact: true }).click();
  const shared = await actionConfirmation(screen, /^Archive archive-project from /);
  await shared.getByRole("button", { name: "Use a local folder instead" }).click();
  const dialog = screen.getByRole("dialog", { name: "Archive archive-project on E2E machine?" });

  await expect(dialog).toContainText("1 linked worktree");
  await dialog.getByRole("button", { name: "Archive", exact: true }).click();
  await app.open("/repos/grid");
  await expect(screen.getByRole("table")).toBeVisible();

  if (await browser.evaluate<boolean>("window.innerWidth < 640")) {
    await screen.getByRole("button", { name: "View options" }).click();
  }

  await screen.getByRole("link", { name: /^Archive/ }).click();
  const entry = cleanupEntry(screen, "archive-project");

  await expect(entry).toBeVisible();
  const archived = path.join(fixtures.archive, "archive-project");
  const archivedWorktree = path.join(fixtures.archive, "archive-worktree");

  await expect.poll(() => existsSync(fixtures.archiveProject)).toBe(false);
  await expect
    .poll(() => readFileSync(path.join(archived, "notes.txt"), "utf8"))
    .toBe("Keep these untracked notes\n");
  await expect
    .poll(() => readFileSync(path.join(archived, "ignored.txt"), "utf8"))
    .toBe("Keep this ignored file\n");
  await expect.poll(() => git(archivedWorktree, "branch", "--show-current")).toBe("feature/e2e");
  await expect
    .poll(() => git(archived, "worktree", "list", "--porcelain"))
    .toContain(archivedWorktree);

  await pickEntryAction(screen, "archive-project", "Unarchive");
  await expect(entry).toBeHidden();
  await expect
    .poll(() => readFileSync(path.join(fixtures.archiveProject, "notes.txt"), "utf8"))
    .toBe("Keep these untracked notes\n");
  await expect
    .poll(() => readFileSync(path.join(fixtures.worktree, "worktree-notes.txt"), "utf8"))
    .toBe("Keep worktree notes\n");
  await expect.poll(() => git(fixtures.worktree, "branch", "--show-current")).toBe("feature/e2e");
  await expect
    .poll(() => git(fixtures.archiveProject, "worktree", "list", "--porcelain"))
    .toContain(fixtures.worktree);
  await expect
    .poll(() => existsSync(path.join(fixtures.archiveProject, ".git/fleetfrog-archive.json")))
    .toBe(false);

  await app.open("/repos/grid");
  await expect(screen.getByRole("row", { name: /^archive-project / })).toBeVisible();
});

test("[deterministic] Local work opens the checkout and Repos remembers the selected view", async ({
  app,
  screen,
  browser,
}) => {
  await app.open("/repos/grid");
  await expect(screen.getByRole("table")).toBeVisible();
  await app.open("/repos");
  await expect(browser).toHaveURL(/\/repos\/grid$/);
  const views = screen.getByRole("navigation", { name: "Repos view" });
  await views.getByRole("link", { name: "Local work" }).click();
  const search = screen.getByRole("searchbox", { name: "Search local work" });
  await screen.getByRole("button", { name: "Search local work" }).click();
  await expect(search).toBeFocused();
  await search.fill("dirty");
  const row = screen.getByRole("link", { name: /^dirty-project, main,/ }).first();
  await expect(row).toContainText("change");
  await search.fill("dirty-pro");
  await search.fill("dirty-project");
  await row.click();
  await expect(
    screen.getByRole("button", { name: "More actions for this checkout" }),
  ).toBeVisible();
  await browser.back();
  await expect(search).toHaveValue("dirty-project");
  await expect(row).toBeFocused();
  await app.open("/repos");
  await expect(browser).toHaveURL(/\/repos\/local-work$/);
  await views.getByRole("link", { name: "Grid" }).click();
  await expect(screen.getByRole("table")).toBeVisible();
  await app.open("/repos");
  await expect(browser).toHaveURL(/\/repos\/grid$/);
});

test("[deterministic] Local work distinguishes unavailable projects and expired pages from empty results", async ({
  app,
  screen,
}) => {
  await app.open("/repos/local-work?project=aaaaaaaa-0000-4000-8000-000000000000");
  await screen.getByRole("button", { name: "Clear project filter", exact: true }).click();
  const row = screen.getByRole("link", { name: /^dirty-project, main,/ }).first();
  await expect(row).toBeVisible();

  await app.open("/repos/local-work?page=99");
  await expect(screen.getByText("This page is empty.")).toBeVisible();
  await screen.getByRole("link", { name: "Last page" }).click();
  await expect(row).toBeVisible();
});

test("[deterministic] closing a checkout returns to the filtered Local work row and scroll position", async ({
  app,
  browser,
  screen,
}) => {
  await app.open("/repos/local-work?q=project&page=0");
  const row = screen.getByRole("list", { name: "Local work" }).getByRole("link").last();
  const pageTop = () => browser.evaluate<number>("() => Math.round(scrollY)");
  const close = screen.getByRole("button", { name: "Close", exact: true });
  await expect(row).toBeVisible();
  await browser.evaluate("() => scrollTo(0, document.documentElement.scrollHeight)");
  await expect.poll(pageTop).toBeGreaterThan(0);
  const top = await pageTop();
  const checkout = await row.getAttribute("href");

  for (const action of ["Menu", "Forward", "Close"]) {
    if (action === "Menu") {
      await row.press("Shift+F10");
      await screen.getByRole("menuitem", { name: "Open checkout", exact: true }).click();
    } else if (action === "Forward") {
      await browser.forward();
    } else {
      await row.click();
    }

    await expect(close).toBeVisible();

    if (action === "Menu") {
      await browser.keyboard.press("Escape");
    } else {
      await close.click();
    }

    await expect(browser).toHaveURL(/\/repos\/local-work\?q=project&page=0$/);
    await expect(row).toBeFocused();
    await expect.poll(pageTop).toBe(top);
  }

  await app.open("/repos");
  await expect(browser).toHaveURL(/\/repos\/local-work$/);

  if (!checkout) {
    throw new Error("The row needs a checkout link");
  }

  await app.open(checkout);
  await close.click();
  await expect(browser).toHaveURL(/\/repos\/grid$/);
});

testOwner(
  "[deterministic] closing a checkout waits for the project filter before restoring the scroll position",
  async ({ fleet, browser, screen }) => {
    await browser.goto(`${fleet.url}/projects`);
    await createProject(screen, "Orchard");
    await linkRepository(screen, "dirty-project");
    await expect(projectReposTab(screen, 1)).toBeVisible();
    const project = new URL(await browser.url()).pathname.split("/").at(-1);
    const width = await browser.evaluate<number>("window.innerWidth");
    await browser.setViewport({ width, height: 280 });
    await browser.goto(`${fleet.url}/repos/local-work?project=${project}`);
    const row = screen.getByRole("list", { name: "Local work" }).getByRole("link").last();
    await expect(row).toBeVisible();
    const pageTop = () => browser.evaluate<number>("() => Math.round(scrollY)");
    await browser.evaluate("() => scrollTo(0, document.documentElement.scrollHeight)");
    await expect.poll(pageTop).toBeGreaterThan(0);
    const top = await pageTop();
    await row.click();
    await screen.getByRole("button", { name: "Close", exact: true }).click();
    await expect(row).toBeFocused();
    await expect.poll(pageTop).toBe(top);
  },
);

test("[deterministic] save a shared archive and restore its ignored files on another machine", async ({
  app,
  browser,
  screen,
}) => {
  await app.open("/repos/grid");
  await screen
    .getByRole("row", { name: /^shared-copy / })
    .getByRole("button", { name: /main/ })
    .click();
  await screen.getByRole("button", { name: "More actions for this checkout" }).click();
  await screen.getByRole("button", { name: "Archive…", exact: true }).click();
  const review = await actionConfirmation(screen, /^Archive shared-copy from /);
  await expect(review).toContainText("ignored.txt");
  await review.getByRole("button", { name: "Save to shared archive" }).click();
  await expect.poll(() => existsSync(path.join(fixtures.projects, "shared-copy"))).toBe(false);
  await app.open("/repos?q=project");

  if (await browser.evaluate<boolean>("window.innerWidth < 640")) {
    await screen.getByRole("button", { name: "View options" }).click();
  }

  await screen.getByRole("link", { name: /^Archive/ }).click();
  await screen.getByRole("link", { name: "Back to Grid" }).click();
  await expect.poll(() => browser.evaluate<string>("() => location.search")).toContain("q=project");
  await app.open("/repos/archive");
  const archived = cleanupEntry(screen, "shared-copy");
  await expect(archived).toContainText("E2E machine");
  await expect(archived).toContainText(/ · [0-9.,]+ [KMGT]B/);
  await pickEntryAction(screen, "shared-copy", "Restore…");
  const restore = screen.getByRole("dialog");
  await expect(restore.getByRole("button", { name: "Restore copy" })).toBeDisabled();
  await restore
    .getByRole("combobox", { name: "Restore on" })
    .selectOption({ label: "E2E clone machine" });
  await restore.getByRole("button", { name: "Restore copy" }).click();
  const copy = path.join(fixtures.secondProjects, "shared-copy");
  await expect.poll(() => readFileSync(path.join(copy, "ignored.txt"), "utf8")).toBe("Local notes");
  await expect.poll(() => git(copy, "branch", "--show-current")).toBe("main");

  await pickEntryAction(screen, "shared-copy", "Restore…");
  await restore
    .getByRole("combobox", { name: "Restore on" })
    .selectOption({ label: "E2E machine" });
  await restore.getByRole("textbox", { name: "New folder" }).fill("~/fixture-repos/restored-copy");
  await restore.getByRole("button", { name: "Restore copy" }).click();
  await expect
    .poll(() => existsSync(path.join(fixtures.projects, "restored-copy", ".git")))
    .toBe(true);
  await archived.getByRole("checkbox").click();
  await expect(screen.getByRole("button", { name: "Delete 1 copy…" })).toBeVisible();
  await expect(
    actionResult(screen, "Restore archived copy shared-copy on E2E machine"),
  ).toBeVisible();

  for (const size of [
    { width: 390, height: 844 },
    { width: 1280, height: 680 },
  ]) {
    await browser.setViewport(size);
    await expect
      .poll(() => notificationGapAbove(browser, ".bottom-actions"))
      .toBeGreaterThanOrEqual(0);
  }

  await screen.getByRole("button", { name: "Delete 1 copy…" }).click();
  await expect(screen.getByText("This skips the Trash. You can't undo it.")).toBeVisible();
  await screen
    .getByRole("combobox", { name: "Delete using" })
    .selectOption({ label: "E2E clone machine" });
  await screen.getByRole("button", { name: "Delete 1 copy", exact: true }).click();
  await expect(screen.getByText("Nothing is archived.")).toBeVisible();
  await app.open("/repos/grid");
  const restored = screen.getByRole("row", { name: /^(shared-copy|restored-copy) / });
  await expect(restored.getByRole("button", { name: /main/ })).toHaveCount(2);
});
