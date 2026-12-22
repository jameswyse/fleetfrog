import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { expect } from "e2e";

import { fixturePaths } from "../../tools/e2e/repositories.ts";
import { button, createProject, linkRepository, testOwner } from "./testOwner.ts";

function recordCodexSession(directory: string) {
  const folder = path.join(directory, ".codex/sessions");
  mkdirSync(folder, { recursive: true });
  const log = readFileSync("apps/agent/tests/fixtures/codex.jsonl", "utf8");
  writeFileSync(
    path.join(folder, "rollout-0f8fad5b-d9cb-469f-a165-70867728950e.jsonl"),
    log.replaceAll("/orchard/api", fixturePaths(directory).clean),
  );
}

testOwner(
  "[deterministic] History readers start without history and can be granted access",
  async ({ fleet, browser, screen }) => {
    await browser.goto(`${fleet.url}/history`);
    await button(screen, "Access and deletions").click();
    await button(screen, "Connect reader").click();
    await screen.getByRole("textbox", { name: "Client name" }).fill("Orchard reader");
    await screen.getByRole("radio", { name: "All current and future projects" }).check();
    await button(screen, "Review access").click();
    await button(screen, "Create token").click();
    await button(screen, "Done").click();

    const reader = screen
      .getByRole("listitem")
      .filter({ has: screen.getByRole("heading", { name: "Orchard reader" }) });

    await expect(reader).toContainText("History off");
    await reader.getByRole("button", { name: /Edit access/ }).click();
    await screen.getByRole("checkbox", { name: "Allow history access" }).check();
    await button(screen, "Review access").click();
    await button(screen, "Save access").click();
    await expect(reader).toContainText("History on");
    await browser.reload();
    await expect(reader).toContainText("History on");
  },
);

testOwner(
  "[deterministic] A session the agent collected on its own is searchable in History and counted in Usage",
  async ({ fleet, browser, screen }) => {
    await browser.goto(`${fleet.url}/projects`);
    await createProject(screen, "Orchard");
    await linkRepository(screen, "clean-project");
    await expect(screen.getByRole("button", { name: /1 copy of clean-project/ })).toBeVisible();
    recordCodexSession(fleet.directory);

    const result = screen.getByRole("button", {
      name: /Orchard .*Codex .*Result_50%\/end.ts.*Open session/,
    });

    await browser.goto(`${fleet.url}/history`);
    await screen.getByRole("textbox", { name: "Exact text (optional)" }).fill("Result_50%/end.ts");
    await expect
      .poll(
        async () => {
          await button(screen, "Search").click();
          await expect(button(screen, "Clear search")).toBeVisible();
          await expect(screen.getByText("Loading history…")).toBeHidden();

          return result.isVisible();
        },
        { timeout: 60_000, intervals: [2_000] },
      )
      .toBe(true);
    await result.click();
    await expect(screen.getByRole("region", { name: "Tool call" })).toBeVisible();
    await browser.reload();
    await expect(screen.getByRole("region", { name: "Tool call" })).toContainText(
      "test --revision=1",
    );
    await expect(screen.getByRole("region", { name: "Assistant" })).toContainText(
      "Fixed by switching to revision two.",
    );

    await browser.goto(`${fleet.url}/usage?from=2026-12-19&to=2026-12-21`);
    const project = screen.getByRole("row", { name: /Orchard/ });
    await expect(project).toContainText("120");
    await project.getByRole("button", { name: "Show only Orchard" }).click();
    await expect(screen.getByRole("row", { name: /example/ })).toContainText("120");
  },
);
