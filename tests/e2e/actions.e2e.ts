import { readFileSync, writeFileSync, unlinkSync, chmodSync, mkdirSync, existsSync } from "node:fs";
import path from "node:path";

import { test } from "@e2e-dev/web";
import { expect } from "e2e";
import { Effect } from "effect";

import { withDashboard } from "../../tools/e2e/dashboard.ts";
import { fleetDirectory } from "../../tools/e2e/fleetDirectory.ts";
import { fixturePaths, git } from "../../tools/e2e/repositories.ts";
import {
  actionResult,
  auditDetails,
  fleetSnapshot,
  openCheckout,
  switchBranch,
  switchMenuItem,
} from "./testFleet.ts";

const directory = fleetDirectory();
const fixtures = fixturePaths(directory);

const slowDownFetch = (repository: string) => {
  const slowUpload = path.join(directory, "slow-upload-pack");
  writeFileSync(slowUpload, '#!/bin/sh\nsleep 15\nexec git-upload-pack "$@"\n');
  chmodSync(slowUpload, 0o755);
  git(repository, "config", "remote.origin.uploadpack", slowUpload);
};

test("[deterministic] fetch updates remote refs without changing checkout files", async ({
  app,
  screen,
}) => {
  const before = git(fixtures.fetch, "rev-parse", "HEAD");
  await openCheckout(app, screen, "fetch-project");
  await screen.getByRole("button", { name: "Fetch", exact: true }).click();
  await expect
    .poll(() => git(fixtures.fetch, "rev-parse", "origin/main"))
    .toBe(git(path.join(directory, "fetch-author"), "rev-parse", "HEAD"));
  expect(git(fixtures.fetch, "rev-parse", "HEAD")).toBe(before);
  expect(readFileSync(path.join(fixtures.fetch, "README.md"), "utf8")).toBe("fetch-project\n");
  await expect(actionResult(screen, "Fetch fetch-project")).toContainText("Fetched");
});

test("[deterministic] stash confirmation cancels without changing files", async ({
  app,
  screen,
}) => {
  await openCheckout(app, screen, "dirty-project");
  await screen.getByRole("button", { name: "Stash", exact: true }).click();
  const dialog = screen.getByRole("dialog", { name: "Stash changes in dirty-project?" });
  await expect(dialog).toContainText("1 changed file");
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  expect(git(fixtures.dirty, "stash", "list")).toBe("");
  expect(readFileSync(path.join(fixtures.dirty, "README.md"), "utf8")).toBe(
    "Uncommitted fixture changes\n",
  );
});

test("[deterministic] pressing Enter twice on Switch branch leaves the checkout alone", async ({
  app,
  screen,
}) => {
  await openCheckout(app, screen, "failure-project");

  const trigger = screen
    .getByRole("complementary")
    .getByRole("button", { name: "Switch branch", exact: true });

  await trigger.press("Enter");
  const choice = switchMenuItem(screen, "feature/e2e");
  await expect(choice).toBeVisible();
  await expect(trigger).toBeFocused();
  await trigger.press("Enter");
  await expect(choice).toBeHidden();
  await expect(trigger).toBeFocused();
  expect(git(fixtures.failure, "branch", "--show-current")).toBe("main");
});

test("[deterministic] Git failure appears in checkout status and the audit log", async ({
  app,
  screen,
}) => {
  const lock = path.join(fixtures.failure, ".git/index.lock");
  writeFileSync(lock, "E2E lock\n");

  try {
    await openCheckout(app, screen, "failure-project");
    await switchBranch(screen, "feature/e2e");
    const result = actionResult(screen, "Switch branch in failure-project");
    await expect(result).toContainText(/Another git process|index.lock|Unable to create/);
    expect(git(fixtures.failure, "branch", "--show-current")).toBe("main");
    await result.getByRole("link", { name: "See details" }).click();
    await expect(auditDetails(screen)).toContainText("failure-project");
    await expect(auditDetails(screen)).toContainText(
      /Another git process|index.lock|Unable to create/,
    );
  } finally {
    unlinkSync(lock);
  }
});

test("[deterministic] Clone shows distinct folder paths at 320 px", async ({
  app,
  browser,
  screen,
}) => {
  const machine = (await fleetSnapshot()).machines.find(
    ({ customName }) => customName === "E2E clone machine",
  );

  if (!machine) {
    throw new Error("The clone test machine is missing");
  }

  const folder = `${fixtures.secondProjects}-backup`;

  const changeFolder = (action: "Add" | "Remove") =>
    withDashboard(app.baseUrl, (client) =>
      client.SetDiscoveryRoots({ machineId: machine.id, action, path: folder }),
    );

  mkdirSync(folder, { recursive: true });
  await changeFolder("Add");

  try {
    await browser.setViewport({ width: 320, height: 844 });
    await app.open("/repos/grid");
    await screen.getByRole("button", { name: "Actions for dirty-project", exact: true }).click();
    await screen.getByRole("button", { name: "Clone to another machine", exact: true }).click();
    const dialog = screen.getByRole("dialog", { name: "Clone dirty-project", exact: true });

    await dialog.getByRole("checkbox", { name: "E2E clone machine" }).press("Space");
    await dialog.getByRole("combobox", { name: "Repository folder" }).selectOption(folder);
    await expect(
      dialog.getByRole("textbox", { name: `New folder inside ${folder}` }),
    ).toBeVisible();
    await expect
      .poll(() =>
        browser.evaluate<boolean>(`(() => {
          const select = document.querySelector('select[aria-label="Repository folder"]');
          const label = select?.previousElementSibling;
          const input = select?.closest('fieldset')?.querySelector('input');
          return label?.textContent === select?.value && label?.scrollWidth === label?.clientWidth
            && input?.getBoundingClientRect().top >= select?.getBoundingClientRect().bottom;
        })()`),
      )
      .toBe(true);
  } finally {
    await changeFolder("Remove");
  }
});

test("[deterministic] clone validates destination and creates a real checkout on another agent", async ({
  app,
  screen,
}) => {
  await app.open("/repos/grid");
  await screen.getByRole("button", { name: "Actions for clone-project", exact: true }).click();
  await screen.getByRole("button", { name: "Clone to another machine", exact: true }).click();
  const dialog = screen.getByRole("dialog", { name: "Clone clone-project", exact: true });
  await dialog.getByRole("button", { name: /Clone/, exact: false }).click();
  await expect(dialog).toContainText("Choose at least one machine");
  await dialog.getByRole("checkbox", { name: "E2E clone machine" }).press("Space");
  const destination = dialog.getByRole("textbox", { name: /New folder inside/ });
  await destination.fill("../outside");
  await dialog.getByRole("button", { name: /^Clone/ }).click();
  await expect(destination).toHaveAttribute("aria-invalid", "true");
  await destination.fill("clone-project");
  await dialog.getByRole("button", { name: /^Clone/ }).click();
  await expect(dialog).toBeHidden();
  const checkout = path.join(fixtures.secondProjects, "clone-project");
  const readme = path.join(checkout, "README.md");
  await expect.poll(() => readFileSync(readme, "utf8")).toBe("clone-project\n");
  await expect.poll(() => git(checkout, "branch", "--show-current")).toBe("main");
  await expect
    .poll(() => git(checkout, "rev-parse", "HEAD"))
    .toBe(git(fixtures.clone, "rev-parse", "HEAD"));
  await expect(
    screen
      .getByRole("row")
      .filter({ hasText: "clone-project" })
      .getByRole("button", { name: /main/ }),
  ).toHaveCount(2);
});

test("[deterministic] repository bulk pull lists eligible and skipped checkouts", async ({
  app,
  screen,
}) => {
  const remote = path.join(directory, "bulk-project.git");
  const author = path.join(directory, "bulk-author");
  git(directory, "clone", remote, author);
  git(author, "config", "user.name", "FleetFrog E2E");
  git(author, "config", "user.email", "e2e@example.test");
  writeFileSync(path.join(author, "bulk.txt"), "Bulk pull update\n");
  git(author, "add", ".");
  git(author, "commit", "-m", "Bulk update");
  git(author, "push", "origin", "main");
  await app.open("/repos/grid");
  await screen.getByRole("button", { name: "Actions for bulk-project", exact: true }).click();
  await screen.getByRole("button", { name: "Pull on every machine", exact: true }).click();
  const dialog = screen.getByRole("dialog");
  await expect(dialog).toContainText("Pull 1 checkout on 1 machine?");
  await dialog.getByRole("button", { name: /Pull/, exact: false }).click();
  await expect(dialog).toBeHidden();
  await expect
    .poll(() => git(fixtures.bulk, "rev-parse", "HEAD"))
    .toBe(git(author, "rev-parse", "HEAD"));
  await expect
    .poll(() => readFileSync(path.join(fixtures.bulk, "bulk.txt"), "utf8"))
    .toBe("Bulk pull update\n");
});

test("[deterministic] fleet and machine pull previews leave dirty checkouts alone on cancellation", async ({
  app,
  screen,
}) => {
  await app.open("/repos/grid");
  await screen.getByRole("button", { name: "Fleet actions", exact: true }).click();
  await screen.getByRole("button", { name: "Pull every checkout", exact: true }).click();
  await expect(screen.getByRole("dialog")).toContainText("dirty-project");
  await expect(screen.getByRole("dialog")).toContainText(/changes|uncommitted/);
  await screen.getByRole("dialog").getByRole("button", { name: "Cancel", exact: true }).click();
  await screen
    .getByRole("columnheader")
    .filter({ hasText: "E2E machine" })
    .getByRole("button")
    .click();
  await screen.getByRole("button", { name: "Pull every checkout", exact: true }).click();
  await expect(screen.getByRole("dialog")).toContainText("E2E machine");
  await screen.getByRole("dialog").getByRole("button", { name: "Cancel", exact: true }).click();
  expect(readFileSync(path.join(fixtures.dirty, "README.md"), "utf8")).toBe(
    "Uncommitted fixture changes\n",
  );
});

test("[deterministic] a running fetch can be cancelled with the keyboard and from the audit log", async ({
  app,
  screen,
}) => {
  slowDownFetch(fixtures.cancel);
  const before = git(fixtures.cancel, "rev-parse", "HEAD");

  try {
    await openCheckout(app, screen, "cancel-project");
    const fetch = screen.getByRole("button", { name: "Fetch", exact: true });
    const cancel = screen.getByRole("button", { name: "Cancel", exact: true });
    const cancelled = actionResult(screen, "Fetch cancel-project");

    await fetch.press("Enter");
    await expect(cancel).toBeFocused();
    await cancel.press("Enter");
    await expect(cancelled).toContainText("Cancelled");
    await expect(fetch).toBeFocused();
    await cancelled.getByRole("button", { name: "Dismiss", exact: true }).click();

    await fetch.click();
    await expect(cancel).toBeVisible();
    await app.open("/settings/audit-log/running");
    await expect(screen.getByRole("main")).toContainText("cancel-project");
    await screen
      .getByRole("button", { name: "Cancel cancel-project on E2E machine", exact: true })
      .click();
    await expect(screen.getByText("Nothing is running", { exact: true })).toBeVisible();
    await openCheckout(app, screen, "cancel-project");
    await expect(screen.getByRole("button", { name: "Fetch", exact: true })).toBeEnabled();
    expect(git(fixtures.cancel, "rev-parse", "HEAD")).toBe(before);
  } finally {
    git(fixtures.cancel, "config", "--unset", "remote.origin.uploadpack");
  }
});

test("[deterministic] the page's name stays on one line beside a running action with text at 200%", async ({
  app,
  browser,
  screen,
}) => {
  slowDownFetch(fixtures.cancel);

  try {
    await openCheckout(app, screen, "cancel-project");
    await screen.getByRole("button", { name: "Fetch", exact: true }).click();
    await expect(screen.getByRole("button", { name: "Cancel", exact: true })).toBeVisible();
    await browser.setViewport({ width: 320, height: 844 });
    await app.open("/settings/audit-log/running");
    await browser.evaluate(`document.documentElement.style.fontSize = "200%"`);
    await expect(screen.getByRole("link", { name: "Actions: 1 running" })).toBeInViewport();
    await expect(screen.getByRole("button", { name: "Settings, menu" })).toBeInViewport();

    await expect
      .poll(() =>
        browser.evaluate<number>(`(() => {
          const name = document.createRange();
          name.selectNodeContents(document.querySelector("[aria-label='Settings, menu'] span"));

          return new Set([...name.getClientRects()].map(({ top }) => top)).size;
        })()`),
      )
      .toBe(1);

    await screen
      .getByRole("button", { name: "Cancel cancel-project on E2E machine", exact: true })
      .click();
    await expect(screen.getByText("Nothing is running", { exact: true })).toBeVisible();
  } finally {
    git(fixtures.cancel, "config", "--unset", "remote.origin.uploadpack");
  }
});

test("[deterministic] clone without a supported remote reports failure and creates no checkout", async ({
  app,
  screen,
}) => {
  await app.open("/repos/grid");
  await screen.getByRole("button", { name: "Actions for dirty-project", exact: true }).click();
  await screen.getByRole("button", { name: "Clone to another machine", exact: true }).click();
  const dialog = screen.getByRole("dialog", { name: "Clone dirty-project", exact: true });
  await dialog.getByRole("checkbox", { name: "E2E clone machine", exact: true }).press("Space");
  await dialog.getByRole("button", { name: /^Clone/ }).click();
  await expect(dialog.getByRole("status")).toContainText("nothing to clone from");
  expect(existsSync(path.join(fixtures.secondProjects, "dirty-project"))).toBe(false);
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
});

test("[deterministic] fleet rescan discovers a newly created repository", async ({
  app,
  screen,
}) => {
  const url = app.baseUrl;

  const { polling } = await fleetSnapshot();

  const setDiscoverySeconds = (discoverySeconds: number) =>
    withDashboard(url, (client) =>
      client.UpdatePolling({ patch: { discoverySeconds } }).pipe(Effect.asVoid),
    );

  await setDiscoverySeconds(3600);

  try {
    const checkout = path.join(fixtures.projects, "rescan-project");
    mkdirSync(checkout);
    git(checkout, "init", "--initial-branch=main");
    git(checkout, "config", "user.name", "FleetFrog E2E");
    git(checkout, "config", "user.email", "e2e@example.test");
    writeFileSync(path.join(checkout, "README.md"), "Discovered after rescan\n");
    git(checkout, "add", ".");
    git(checkout, "commit", "-m", "Rescan fixture");
    await app.open("/repos/grid");
    await screen.getByRole("button", { name: "Fleet actions", exact: true }).click();
    await screen.getByRole("button", { name: "Rescan every machine", exact: true }).click();
    await expect(screen.getByRole("row", { name: /^rescan-project / })).toBeVisible();
  } finally {
    await setDiscoverySeconds(polling.discoverySeconds);
  }
});
