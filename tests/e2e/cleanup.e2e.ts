import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import { test } from "@e2e-dev/web";
import { expect } from "e2e";

import { fleetDirectory } from "../../tools/e2e/fleetDirectory.ts";
import { fixturePaths, git, workingTreeChanges } from "../../tools/e2e/repositories.ts";
import {
  actionConfirmation,
  cleanupEntry,
  pickEntryAction,
  fleetSnapshot,
  openCheckout,
  selectedWorkingTree,
  switchMenuItem,
} from "./testFleet.ts";

import type { App, Screen } from "e2e";

const fixtures = fixturePaths(fleetDirectory());

const trash =
  process.platform === "darwin"
    ? "Library/Application Support/FleetFrog/Trash"
    : "agent-data/fleetfrog/trash";

async function trashPayload(originalPath: string) {
  const item = (await fleetSnapshot()).machines
    .flatMap((machine) => machine.trash)
    .find((entry) => entry.originalPath === originalPath);

  if (item === undefined) {
    throw new Error(`No trash entry for ${originalPath}`);
  }

  const directory = path.join(fleetDirectory(), trash, item.id);
  await expect.poll(() => existsSync(path.join(directory, "checkout"))).toBe(true);

  return directory;
}

async function trashCheckout(app: App, screen: Screen, name: string) {
  await openCheckout(app, screen, name);
  await screen.getByRole("button", { name: "More actions for this checkout" }).click();
  await screen.getByRole("button", { name: "Move to the trash…", exact: true }).click();
  const dialog = await actionConfirmation(screen, /^Move .+ to the trash\?$/u);
  await dialog.getByRole("button", { name: "Move to the trash", exact: true }).click();
  await expect(dialog).toBeHidden();
  await app.open("/trash");
  const entry = cleanupEntry(screen, name);
  await expect(entry).toBeVisible();

  return entry;
}

test("[deterministic] stash tracked and untracked files, drop to trash and restore the stash", async ({
  app,
  screen,
}) => {
  await openCheckout(app, screen, "stash-project");
  await screen.getByRole("button", { name: "Stash", exact: true }).click();
  await screen
    .getByRole("dialog")
    .getByRole("button", { name: "Stash 2 files", exact: true })
    .click();
  await expect.poll(() => workingTreeChanges(fixtures.stash)).toBe("");
  await expect
    .poll(() => git(fixtures.stash, "show", "stash@{0}:README.md"))
    .toBe("Tracked stash changes");
  await expect
    .poll(() => git(fixtures.stash, "show", "stash@{0}^3:notes.txt"))
    .toBe("Untracked stash changes");
  const sha = git(fixtures.stash, "rev-parse", "stash@{0}");
  await screen.getByRole("button", { name: /Drop stash 0,/ }).click();
  await screen
    .getByRole("dialog")
    .getByRole("button", { name: "Drop 1 stash", exact: true })
    .click();
  await expect.poll(() => git(fixtures.stash, "stash", "list")).toBe("");
  await app.open("/trash");
  const entry = screen.getByRole("listitem").filter({ hasText: "Stash in stash-project" });
  await expect(entry).toBeVisible();
  await entry.getByRole("button", { name: "Restore", exact: true }).click();
  await expect(entry).toBeHidden();
  await expect.poll(() => git(fixtures.stash, "rev-parse", "stash@{0}")).toBe(sha);
});

test("[deterministic] discard changes moves them to the trash and restores them as a stash", async ({
  app,
  screen,
}) => {
  await openCheckout(app, screen, "discard-project");
  await screen.getByRole("button", { name: "More actions for this checkout" }).click();
  await screen.getByRole("button", { name: "Discard changes…", exact: true }).click();
  const dialog = await actionConfirmation(screen, "Discard changes in discard-project?");
  await expect(dialog).toContainText("1 changed file and 1 untracked file");
  await expect(dialog).toContainText("go to the Trash");
  await dialog.getByRole("button", { name: "Discard 2 files", exact: true }).click();
  await expect.poll(() => workingTreeChanges(fixtures.discard)).toBe("");
  await expect
    .poll(() => readFileSync(path.join(fixtures.discard, "README.md"), "utf8"))
    .toBe("discard-project\n");
  await expect.poll(() => existsSync(path.join(fixtures.discard, "notes.txt"))).toBe(false);
  await expect
    .poll(() => readFileSync(path.join(fixtures.discard, "ignored.txt"), "utf8"))
    .toBe("Ignored content to keep\n");
  await app.open("/trash");
  const entry = screen.getByRole("listitem").filter({ hasText: "Stash in discard-project" });
  await expect(entry).toBeVisible();
  await expect.poll(() => git(fixtures.discard, "stash", "list")).toBe("");
  await entry.getByRole("button", { name: "Restore", exact: true }).click();
  await expect(entry).toBeHidden();
  await expect
    .poll(() => git(fixtures.discard, "show", "stash@{0}:README.md"))
    .toBe("Tracked changes to discard");
  await expect
    .poll(() => git(fixtures.discard, "show", "stash@{0}^3:notes.txt"))
    .toBe("Untracked notes to discard");
});

test("[deterministic] tidy branches leaves out ignored branches and restores local-only commits", async ({
  app,
  screen,
}) => {
  const sha = git(fixtures.branches, "rev-parse", "local-only");
  await openCheckout(app, screen, "branches-project");
  await screen.getByRole("button", { name: "Tidy branches…", exact: true }).click();
  const dialog = screen.getByRole("dialog", { name: "Tidy branches in branches-project" });
  await expect(dialog).toContainText("Leaving out main, which your Cleanup settings ignore.");
  await expect(dialog).not.toContainText("Can't delete yet");
  const merged = dialog.getByRole("checkbox", { name: /feature\/e2e/ });
  await expect(merged).toBeChecked();
  await dialog.getByRole("button", { name: "Select none in Merged", exact: true }).click();
  await expect(merged).not.toBeChecked();
  await dialog.getByRole("checkbox", { name: /local-only/ }).press("Space");
  await dialog.getByRole("button", { name: "Delete 1 branch", exact: true }).click();
  await expect.poll(() => git(fixtures.branches, "branch", "--list", "local-only")).toBe("");
  expect(git(fixtures.branches, "branch", "--show-current")).toBe("main");
  expect(git(fixtures.branches, "branch", "--list", "feature/e2e")).toContain("feature/e2e");
  await app.open("/trash");
  const entry = screen.getByRole("listitem").filter({ hasText: "Branch in branches-project" });
  await entry.getByRole("button", { name: "Restore", exact: true }).click();
  await expect(entry).toBeHidden();
  await expect.poll(() => git(fixtures.branches, "rev-parse", "local-only")).toBe(sha);
  await expect
    .poll(() => git(fixtures.branches, "show", "local-only:local.txt"))
    .toBe("Keep this branch commit");
});

test("[deterministic] move checkout to trash, cancel purge and restore all content", async ({
  app,
  screen,
}) => {
  const sha = git(fixtures.trash, "rev-parse", "HEAD");
  const entry = await trashCheckout(app, screen, "trash-project");
  await expect.poll(() => existsSync(fixtures.trash)).toBe(false);
  await entry.getByRole("button", { name: "Delete permanently", exact: true }).click();
  const dialog = screen.getByRole("dialog", { name: "Permanently delete trash-project?" });
  await expect(dialog).toContainText("This can't be undone");
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(entry).toBeVisible();
  await entry.getByRole("button", { name: "Restore", exact: true }).click();
  await expect(entry).toBeHidden();
  await expect.poll(() => git(fixtures.trash, "rev-parse", "HEAD")).toBe(sha);
  await expect
    .poll(() => readFileSync(path.join(fixtures.trash, "notes.txt"), "utf8"))
    .toBe("Restore these notes\n");
  await expect
    .poll(() => readFileSync(path.join(fixtures.trash, "ignored.txt"), "utf8"))
    .toBe("Restore ignored content\n");
});

test("[deterministic] permanently delete one sandbox trash entry", async ({ app, screen }) => {
  const entry = await trashCheckout(app, screen, "purge-project");
  const payload = await trashPayload(fixtures.purge);
  await entry.getByRole("button", { name: "Delete permanently", exact: true }).click();
  await screen
    .getByRole("dialog")
    .getByRole("button", { name: "Delete permanently", exact: true })
    .click();
  await expect(entry).toBeHidden();
  await expect.poll(() => existsSync(payload)).toBe(false);
  expect(existsSync(fixtures.purge)).toBe(false);
  await app.open("/repos/grid");
  await expect(screen.getByRole("row").filter({ hasText: "purge-project" })).toHaveCount(0);
});

test("[deterministic] direct permanent deletion skips the trash", async ({ app, screen }) => {
  await openCheckout(app, screen, "delete-project");
  await screen.getByRole("button", { name: "More actions for this checkout" }).click();
  await screen.getByRole("button", { name: "Move to the trash…", exact: true }).click();
  const dialog = await actionConfirmation(screen, /delete-project on E2E machine/);
  await dialog.getByRole("checkbox", { name: /Skip the trash/ }).press("Space");
  await expect(dialog).toContainText("lost for good");
  await dialog.getByRole("button", { name: "Delete permanently", exact: true }).click();
  await expect.poll(() => existsSync(fixtures.delete)).toBe(false);
  await app.open("/trash");
  await expect(cleanupEntry(screen, "delete-project")).toHaveCount(0);
});

test("[deterministic] empty trash confirms and purges multiple sandbox checkouts", async ({
  app,
  screen,
}) => {
  await trashCheckout(app, screen, "empty-trash-a-project");
  await trashCheckout(app, screen, "empty-trash-b-project");

  const payloads = await Promise.all([
    trashPayload(fixtures.emptyTrashA),
    trashPayload(fixtures.emptyTrashB),
  ]);

  await app.open("/repos/trash");
  await screen.getByRole("button", { name: "Empty Trash", exact: true }).click();
  const dialog = screen.getByRole("dialog", { name: "Empty the repos trash?", exact: true });
  await expect(dialog).toContainText("2 checkouts");
  await dialog.getByRole("button", { name: "Empty the repos trash", exact: true }).click();
  await expect(screen.getByText("No deleted checkouts, branches or stashes.")).toBeVisible();

  for (const payload of payloads) {
    await expect.poll(() => existsSync(payload)).toBe(false);
  }

  expect(existsSync(fixtures.emptyTrashA)).toBe(false);
  expect(existsSync(fixtures.emptyTrashB)).toBe(false);
});

test("[deterministic] worktree removal stashes changes and preserves its branch", async ({
  app,
  screen,
}) => {
  await openCheckout(app, screen, "remove-worktree-project");
  await screen.getByRole("button", { name: "Switch branch", exact: true }).click();
  await expect(switchMenuItem(screen, "feature/e2e")).toHaveCount(0);
  await screen
    .getByRole("button", {
      name: /^Show the worktree at .*removable-worktree, which has feature\/e2e/,
    })
    .click();
  await expect(selectedWorkingTree(screen, "feature/e2e")).toBeVisible();
  const remove = screen.getByRole("button", { name: "Remove worktree…", exact: true });

  if (!(await remove.isVisible())) {
    await screen.getByRole("button", { name: "More actions for this checkout" }).click();
  }

  await remove.click();
  const dialog = await actionConfirmation(screen, "Remove this worktree?");
  await expect(dialog).toContainText("ignored.txt");
  await expect(dialog.getByRole("radio", { name: /Stash them/ })).toBeChecked();
  await dialog.getByRole("button", { name: "Remove worktree", exact: true }).click();
  await expect.poll(() => existsSync(fixtures.removableWorktree)).toBe(false);
  await expect
    .poll(() => git(fixtures.removeWorktree, "branch", "--list", "feature/e2e"))
    .toContain("feature/e2e");
  await expect
    .poll(() => git(fixtures.removeWorktree, "show", "stash@{0}:README.md"))
    .toBe("Keep removed worktree changes");
  await expect
    .poll(() => git(fixtures.removeWorktree, "worktree", "list", "--porcelain"))
    .not.toContain(fixtures.removableWorktree);
});

test("[deterministic] an archived checkout can be trashed, restored and unarchived", async ({
  app,
  screen,
}) => {
  await openCheckout(app, screen, "archive-trash-project");
  await screen.getByRole("button", { name: "More actions for this checkout" }).click();
  await screen.getByRole("button", { name: "Archive…", exact: true }).click();
  let dialog = await actionConfirmation(screen, /^Archive archive-trash-project /);
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  expect(existsSync(fixtures.archiveTrash)).toBe(true);
  await screen.getByRole("button", { name: "More actions for this checkout" }).click();
  await screen.getByRole("button", { name: "Archive…", exact: true }).click();
  dialog = await actionConfirmation(screen, /^Archive archive-trash-project /);
  await dialog.getByRole("button", { name: "Use a local folder instead" }).click();
  await dialog.getByRole("button", { name: "Archive", exact: true }).click();
  await app.open("/repos/archive");
  const archivedEntry = cleanupEntry(screen, "archive-trash-project");
  await pickEntryAction(screen, "archive-trash-project", "Move to the trash…");
  dialog = screen.getByRole("dialog");
  await dialog.getByRole("button", { name: "Move to the trash", exact: true }).click();
  await expect(archivedEntry).toBeHidden();
  await app.open("/repos/trash");
  const trashedEntry = cleanupEntry(screen, "archive-trash-project");
  await pickEntryAction(screen, "archive-trash-project", "Restore");
  await expect(trashedEntry).toBeHidden();
  await app.open("/repos/archive");
  await pickEntryAction(screen, "archive-trash-project", "Unarchive");
  await expect(archivedEntry).toBeHidden();
  await expect.poll(() => git(fixtures.archiveTrash, "branch", "--show-current")).toBe("main");
});
