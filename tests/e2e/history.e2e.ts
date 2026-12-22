import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { expect } from "e2e";

import { agentBinary } from "../../tools/e2e/environment.ts";
import { fixturePaths } from "../../tools/e2e/repositories.ts";
import { button, createProject, linkRepository, testOwner } from "./testOwner.ts";

function importCodex(directory: string, source: string) {
  const home = path.join(directory, "codex");
  mkdirSync(path.join(home, "sessions"), { recursive: true });
  const log = readFileSync("apps/agent/tests/fixtures/codex.jsonl", "utf8");
  writeFileSync(
    path.join(home, "sessions/example.jsonl"),
    log.replaceAll("/orchard/api", fixturePaths(directory).clean),
  );
  execFileSync("script", ["-qec", '"$AGENT" history import "$SOURCE"', "/dev/null"], {
    input: "import\n",
    timeout: 30_000,
    env: {
      HOME: directory,
      CODEX_HOME: home,
      FLEETFROG_INSTANCE: "dev",
      FLEETFROG_CONFIG_DIR: path.join(directory, "agent-config"),
      AGENT: agentBinary,
      SOURCE: source,
    },
  });
}

testOwner(
  "[deterministic] History readers start without history and can be granted access",
  async ({ fleet, browser, screen }) => {
    await browser.goto(`${fleet.url}/history`);
    await button(screen, "Sources and access").click();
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
  "[deterministic] History finds a tool result and its correction after a Codex import",
  async ({ fleet, browser, screen }) => {
    await browser.goto(`${fleet.url}/projects`);
    await createProject(screen, "Orchard");
    await linkRepository(screen, "clean-project");
    await expect(screen.getByRole("button", { name: /1 copy of clean-project/ })).toBeVisible();
    await browser.goto(`${fleet.url}/history`);
    await button(screen, "Sources and access").click();
    await screen
      .getByRole("button", { name: /Approve Codex for E2E machine .*clean-project/ })
      .click();
    await button(screen, "Approve Codex").click();

    const approval = screen
      .getByRole("listitem")
      .filter({ has: screen.getByRole("heading", { name: /Codex .*Orchard .*E2E machine/ }) });

    await expect(approval).toContainText("fleetfrog history import");

    const source = (await approval.textContent())?.match(
      /fleetfrog history import ([a-f0-9-]+)/,
    )?.[1];

    if (!source) {
      throw new Error("No source ID in the import command");
    }

    importCodex(fleet.directory, source);
    await button(screen, "Back to history").click();
    await screen.getByRole("textbox", { name: "Exact text (optional)" }).fill("Result_50%/end.ts");
    await button(screen, "Search").click();
    await screen
      .getByRole("button", { name: /Orchard .*Codex .*Result_50%\/end.ts.*Open session/ })
      .click();
    await expect(screen.getByRole("region", { name: "Tool call" })).toBeVisible();
    await browser.reload();
    await expect(screen.getByRole("region", { name: "Tool call" })).toContainText(
      "test --revision=1",
    );
    await expect(screen.getByRole("region", { name: "Assistant" })).toContainText(
      "Fixed by switching to revision two.",
    );
  },
);
