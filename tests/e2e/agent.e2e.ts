import { existsSync } from "node:fs";
import path from "node:path";

import { test } from "@e2e-dev/web";
import { expect } from "e2e";

import { fleetDirectory } from "../../tools/e2e/fleetDirectory.ts";
import { fixturePaths, git, workingTreeChanges } from "../../tools/e2e/repositories.ts";
import { cleanupEntry, selectedWorkingTree } from "./testFleet.ts";

const fixtures = fixturePaths(fleetDirectory());

test("[agent] search the repository grid", async ({ app, agent, screen }) => {
  await app.open("/repos/grid");
  await expect(screen.getByRole("row", { name: /agent-switch-project/ })).toBeVisible();
  await agent.act("Use the search field to filter the repository grid to agent-switch-project.");
  await expect(screen.getByRole("searchbox", { name: "Search repositories" })).toHaveValue(
    "agent-switch-project",
  );
  await expect(screen.getByRole("table").getByRole("row")).toHaveCount(2);
});

test("[agent] switch a checkout to another branch", async ({ app, agent, screen }) => {
  await app.open("/repos/grid");
  await expect(screen.getByRole("row", { name: /agent-switch-project/ })).toBeVisible();
  await agent.act(
    "Open agent-switch-project's checkout on E2E machine, then use its Switch branch menu to switch it from main to feature/e2e.",
  );
  await expect(selectedWorkingTree(screen, "feature/e2e")).toBeVisible();
  await expect
    .poll(() => git(fixtures.agentSwitch, "branch", "--show-current"))
    .toBe("feature/e2e");
  await expect.poll(() => workingTreeChanges(fixtures.agentSwitch)).toBe("");
});

test("[agent] archive and unarchive a checkout", async ({ app, agent, screen }) => {
  await app.open("/repos/grid");
  await expect(screen.getByRole("row", { name: /agent-archive-project/ })).toBeVisible();
  await agent.act(
    "Open agent-archive-project's checkout on E2E machine, choose Archive from its More actions menu and keep the checkout on E2E machine in its local archive folder. Then open the archive from the Archive link on the Repos page's Grid tab.",
  );
  const entry = cleanupEntry(screen, "agent-archive-project");

  await expect(entry).toBeVisible();
  await expect.poll(() => existsSync(fixtures.agentArchive)).toBe(false);
  await expect
    .poll(() =>
      git(path.join(fixtures.archive, "agent-archive-project"), "branch", "--show-current"),
    )
    .toBe("main");
  await agent.act(
    "Unarchive agent-archive-project so it returns to its original repository folder.",
  );
  await app.open("/repos/archive");
  await expect(screen.getByRole("heading", { name: "Archive", exact: true })).toBeVisible();
  await expect(entry).toBeHidden();
  await expect.poll(() => git(fixtures.agentArchive, "branch", "--show-current")).toBe("main");
  await app.open("/repos/grid");
  await expect(screen.getByRole("row", { name: /agent-archive-project/ })).toBeVisible();
});

test("[agent] find a machine's configuration without changing it", async ({
  app,
  agent,
  screen,
}) => {
  await app.open("/repos");
  await agent.act(
    "Open Fleet, then E2E machine's settings. Inspect its configuration and leave it unchanged.",
  );
  await expect(screen.getByRole("textbox", { name: "Display name", exact: true })).toHaveValue(
    "E2E machine",
  );
  await expect(screen.getByRole("textbox", { name: "Archive folder", exact: true })).toHaveValue(
    fixtures.archive,
  );
  await expect(screen.getByRole("button", { name: "Rescan", exact: true })).toBeEnabled();
});

test("[agent] navigate to running activity", async ({ app, agent, screen }) => {
  await app.open("/repos");
  await agent.act(
    "Open the audit log in Settings and show its Running page to see whether any actions are still in progress.",
  );
  await expect(screen.getByRole("heading", { name: "Audit log", exact: true })).toBeVisible();
  await expect(screen.getByText("Nothing is running", { exact: true })).toBeVisible();
});
