import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { test } from "@e2e-dev/web";
import { expect } from "e2e";

import { startDemoHub } from "../../tools/demo/demoHub.ts";
import { fleetDirectory } from "../../tools/e2e/fleetDirectory.ts";
import { fixturePaths, git } from "../../tools/e2e/repositories.ts";
import { actionResult, fleetSnapshot } from "./testFleet.ts";

test("[deterministic] phone Clean up keeps the step and review visible at 200% text", async ({
  browser,
  screen,
}) => {
  const hub = await startDemoHub({ signal: AbortSignal.timeout(110_000) });

  const checkStep = async (name: string) => {
    await expect(screen.getByRole("heading", { name: "Clean up · " + name })).toBeFocused();
    expect(
      await browser.evaluate<number>("document.documentElement.scrollWidth - innerWidth"),
    ).toBe(0);
  };

  try {
    await browser.setViewport({ width: 320, height: 844 });
    await browser.goto(hub.url + "/repos/clean-up");
    await browser.evaluate('document.documentElement.style.fontSize = "200%"');
    await checkStep("Measure Step 1 of 3");
    await screen.getByRole("checkbox", { name: /^MacBook Pro/ }).check();
    await screen.getByRole("button", { name: "Measure 1 machine" }).click();
    await checkStep("Choose Step 2 of 3");
    await screen.getByRole("button", { name: /Select .* finished worktrees/ }).click();
    await screen.getByRole("button", { name: "Search repos and folders" }).click();
    const review = screen.getByRole("button", { name: /Review .* folders/ });
    await expect(review).toBeInViewport({ ratio: 1 });
    await review.click();
    await checkStep("Review Step 3 of 3");
    await expect(screen.getByText(/Deletes .* worktrees permanently/)).toBeVisible();
    await expect(screen.getByText("/Users/kit/Projects/fleetfrog-sticky-header")).toBeVisible();
    await screen.getByRole("button", { name: "Back", exact: true }).click();
    await screen.getByRole("button", { name: "Back to Measure" }).click();
    await checkStep("Measure Step 1 of 3");
  } finally {
    await hub.close();
  }
});

test("[deterministic] clean up worktrees created after the daily disk measurement", async ({
  app,
  screen,
}) => {
  const root = fleetDirectory();
  const { projects } = fixturePaths(root);
  const main = path.join(projects, "after-measurement");
  const tree = path.join(projects, "later-worktree");
  const changed = path.join(projects, "later-edits");

  const machine = (await fleetSnapshot()).machines.find(
    (item) => item.customName === "E2E machine",
  );

  if (!machine) {
    throw new Error("Missing E2E machine");
  }

  await app.open("/fleet/" + machine.id + "?tab=disk");
  const measure = screen.getByRole("button", { name: "Measure disk", exact: true });
  await expect(
    screen.getByRole("button", { name: /^(Measure disk|Stop|Measure again)$/ }).first(),
  ).toBeVisible();

  if (await measure.isVisible()) {
    await measure.click();
  }

  await expect(screen.getByRole("button", { name: "Measure again" })).toBeVisible({
    timeout: 30000,
  });

  git(projects, "clone", path.join(root, "fetch-project.git"), main);
  appendFileSync(path.join(main, ".git/info/exclude"), "\n.env\nnode_modules/\n");
  const builds = path.join(main, "node_modules");
  mkdirSync(builds);
  writeFileSync(path.join(builds, "generated"), "build");
  const fetchHead = path.join(main, ".git/FETCH_HEAD");
  writeFileSync(fetchHead, "");
  git(main, "worktree", "add", "-b", "later", tree);
  git(main, "worktree", "add", "-b", "edits", changed);
  await expect
    .poll(
      async () =>
        (await fleetSnapshot()).repositories
          .flatMap(({ checkouts }) => checkouts)
          .filter(({ checkout }) => [main, tree, changed].includes(checkout.path)).length,
      { timeout: 20000 },
    )
    .toBe(3);

  await screen.getByRole("link", { name: "Clean up", exact: true }).click();
  await screen.getByRole("button", { name: "Measure 1 machine" }).click();
  const repo = screen.getByRole("button", { name: /^(fetch-project|after-measurement) / });
  await expect(repo).toHaveAttribute("aria-expanded", "false");
  await repo.click();
  await expect(screen.getByText("Has 2 worktrees", { exact: true })).toBeVisible();
  await screen.getByText(tree, { exact: true }).click();
  await screen.getByText(changed, { exact: true }).click();
  await repo.click();
  await expect(repo).toContainText("2 selected");
  const search = screen.getByRole("searchbox", { name: "Search repos and folders" });
  await screen.getByRole("button", { name: "Search repos and folders" }).click();
  await search.fill("later-edits");
  await expect(screen.getByText("1 hidden by filters")).toBeVisible();
  await expect(screen.getByText(tree, { exact: true })).toBeHidden();
  writeFileSync(path.join(tree, ".env"), "Reviewed");
  writeFileSync(path.join(changed, ".env"), "Reviewed");
  await screen.getByRole("button", { name: "Review 2 folders", exact: true }).click();
  await expect(screen.getByText(tree, { exact: true })).toBeVisible();
  await expect(screen.getByText(changed, { exact: true })).toBeVisible();
  await expect(
    screen.getByText("Also deletes the ignored file .env.", { exact: true }),
  ).toHaveCount(2);
  writeFileSync(path.join(changed, ".env"), "Keep this file");
  await screen.getByRole("button", { name: "Delete 2 worktrees" }).click();
  await expect(screen.getByText("Removed", { exact: true })).toBeVisible();
  await expect(screen.getByText("Removed the worktree", { exact: true })).toBeHidden();
  await expect(screen.getByText("Failed", { exact: true })).toBeVisible();
  await expect(screen.getByText(/Ignored files changed after review/)).toBeVisible();
  await screen.getByRole("button", { name: "Back to list", exact: true }).click();
  await search.fill("");
  await expect(repo).toHaveAttribute("aria-expanded", "false");
  await repo.click();
  await expect(screen.getByText(tree, { exact: true })).toBeHidden();
  await expect(screen.getByText(changed, { exact: true })).toBeVisible();
  expect(existsSync(tree)).toBe(false);
  expect(readFileSync(path.join(changed, ".env"), "utf8")).toBe("Keep this file");
  expect(git(main, "branch", "--list", "later")).toContain("later");

  await screen.getByRole("button", { name: "Clear build files" }).click();
  await screen.getByText(main, { exact: true }).click();
  const result = actionResult(screen, "Clean up folders on E2E machine");

  if (await result.isVisible()) {
    await result.getByRole("button", { name: "Dismiss", exact: true }).click();
  }

  await screen.getByRole("button", { name: "Review 1 folder", exact: true }).click();
  await screen.getByRole("button", { name: "Delete 1 build folder", exact: true }).click();
  await screen.getByRole("button", { name: "Back to list", exact: true }).click();
  expect(existsSync(builds)).toBe(false);
  expect(readFileSync(fetchHead, "utf8")).toBe("");
});
