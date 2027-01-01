import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

import { expect } from "e2e";

import { findSessions } from "../../tools/e2e/mcpClient.ts";
import { fixturePaths } from "../../tools/e2e/repositories.ts";
import { actionConfirmation, openPage, openSettings } from "./testFleet.ts";
import {
  button,
  chooseLayout,
  createOwnerTest,
  createProject,
  link,
  linkRepository,
  projectReposTab,
  testOwner,
} from "./testOwner.ts";

import type { Browser } from "@e2e-dev/web";
import type { Locator, Screen } from "e2e";
import type { Schema } from "effect";

const recorded = {
  id: "0f8fad5b-d9cb-469f-a165-70867728950e",
  startedAt: "2026-12-20T00:00",
  prompt: "Find the failing revision.",
  reply: "Fixed by switching to revision two.",
};

function recordCodexSession(directory: string, session: Partial<typeof recorded> = {}) {
  const { id, startedAt, prompt, reply } = { ...recorded, ...session };
  const folder = path.join(directory, ".codex/sessions");
  mkdirSync(folder, { recursive: true });
  const log = readFileSync("apps/agent/tests/fixtures/codex.jsonl", "utf8");
  writeFileSync(
    path.join(folder, `rollout-${id}.jsonl`),
    log
      .replaceAll(recorded.id, id)
      .replaceAll(recorded.startedAt, startedAt)
      .replaceAll("/orchard/api", fixturePaths(directory).clean)
      .replace("failed Result_50%", "passed\\n".repeat(60) + "failed Result_50%")
      .replace(JSON.stringify(recorded.prompt), () => JSON.stringify(prompt))
      .replace(JSON.stringify(recorded.reply), () => JSON.stringify(reply)),
  );
}

function collectionSwitch(screen: Screen, agent: string) {
  return screen.getByRole("checkbox", { name: `Collect ${agent} sessions on E2E machine` });
}

async function expectSessionUsage(browser: Browser, screen: Screen, tokens: RegExp) {
  const usage = screen.getByText(tokens);

  if (await browser.evaluate<boolean>("matchMedia('(width < 47rem)').matches")) {
    const details = button(screen, "Details");
    await expect(details).toBeVisible();
    await expect(usage).toBeHidden();
    await details.click();
  }

  await expect(usage).toBeVisible();
}

async function waitUntilCollected(browser: Browser, session: Locator) {
  const timeouts = [2_000, 4_000];

  await expect(async () => {
    await browser.reload();
    await expect(session).toBeVisible({ timeout: timeouts.shift() ?? 10_000 });
  }).toPass({ timeout: 60_000 });
}

function yesterday() {
  return new Date(Date.now() - 24 * 60 * 60 * 1000)
    .toISOString()
    .slice(0, "YYYY-MM-DDTHH:MM".length);
}

const testCodexSession = createOwnerTest((directory) =>
  recordCodexSession(directory, { startedAt: yesterday() }),
);

testCodexSession(
  "[deterministic] an agent connected from Settings finds a session once someone allows it, and its link opens the match",
  async ({ fleet, browser, screen }) => {
    await browser.goto(`${fleet.url}/history?view=sources`);
    await expect(screen.getByRole("list", { name: /Session collection/ })).toBeVisible();
    await openPage(screen, "Sessions");
    await waitUntilCollected(
      browser,
      screen.getByRole("link", { name: /Find the failing revision/ }),
    );
    await openSettings(screen, "Clients");
    await button(screen, "Create token").click();
    await screen.getByRole("textbox", { name: "Client name" }).fill("Orchard reader");
    await screen.getByRole("radio", { name: "All projects" }).check();
    await screen
      .getByRole("dialog", { name: "Create a token" })
      .getByRole("button", { name: "Create token", exact: true })
      .click();
    const address = await screen.getByRole("textbox", { name: "MCP address" }).inputValue();
    await button(screen, "Show token").click();
    const token = await screen.getByRole("textbox", { name: "Token" }).inputValue();
    await button(screen, "Done").click();

    const reader = screen
      .getByRole("listitem")
      .filter({ has: screen.getByRole("heading", { name: "Orchard reader" }) });

    await expect(reader).toContainText("Can’t read sessions");
    const search = () => findSessions({ address, token, text: "result_50%/end.ts" });
    expect(await search()).toEqual({ refused: "Denied" });
    await reader.getByRole("button", { name: /Edit access/ }).click();
    await screen.getByRole("checkbox", { name: "Allow reading sessions" }).check();
    await button(screen, "Save access").click();
    await expect(reader).toContainText("Can read sessions");
    await browser.reload();
    await expect(reader).toContainText("Can read sessions");

    const found = await search();
    expect(found.links).toHaveLength(1);
    await browser.goto(String(found.links?.[0]));
    await expect(screen.getByRole("heading", { name: /Find the failing revision/ })).toBeVisible();
    await expect(browser).toHaveTitle(/^Find the failing revision.* · FleetFrog$/);
    const output = screen.getByRole("region", { name: "Output" });
    const match = output.getByText("Result_50%/end.ts", { exact: true });
    await expect(match).toBeInViewport();
  },
);

const onePage = 50;

const pruneId = (index: number) => `0f8fad5b-d9cb-469f-a165-${String(index).padStart(12, "0")}`;

const recordRows = (count: number) => (directory: string) => {
  for (let index = 1; index <= count; index += 1) {
    recordCodexSession(directory, {
      id: pruneId(index),
      startedAt: `2026-12-20T00:${String(index).padStart(2, "0")}`,
      prompt: `Prune row ${index}.`,
    });
  }
};

const testSessionPages = createOwnerTest(recordRows(onePage + 2));
const testFullPage = createOwnerTest(recordRows(onePage));

testSessionPages(
  "[deterministic] the last page of sessions takes keyboard focus to its first new row, and deleting a session from its menu takes it to the next",
  async ({ fleet, browser, screen }) => {
    await browser.goto(`${fleet.url}/sessions?agents=["codex"]`);
    await waitUntilCollected(
      browser,
      screen.getByRole("status").filter({ hasText: `${onePage + 2} sessions` }),
    );
    await browser.goto(`${fleet.url}/sessions`);
    const more = screen.getByRole("button", { name: /^Show more sessions/ });
    const rows = screen.getByRole("link", { name: /Prune row/ });
    await expect(rows).toHaveCount(onePage);
    await more.press("Enter");
    await expect(rows).toHaveCount(onePage + 2);
    await expect(rows.nth(onePage)).toBeFocused();

    const next = await rows.nth(onePage + 1).getAttribute("href");
    await rows.nth(onePage).press("Shift+F10");
    await screen.getByRole("menuitem", { name: "Delete session…" }).click();
    await screen.getByRole("dialog").getByRole("button", { name: "Delete session" }).click();
    await expect(rows).toHaveCount(onePage + 1);
    await expect(rows.nth(onePage)).toHaveAttribute("href", String(next));
    await expect(rows.nth(onePage)).toBeFocused();
  },
);

for (const input of ["pointer", "keyboard"] as const) {
  testFullPage(
    `[deterministic] a new session waits for the menu and recent ${input} input, then appears without taking focus`,
    async ({ fleet, browser, screen }) => {
      await browser.clock.install();
      await browser.goto(`${fleet.url}/sessions?agents=["codex"]`);
      await waitUntilCollected(
        browser,
        screen.getByRole("status").filter({ hasText: `${onePage} sessions` }),
      );
      const more = screen.getByText("Show more sessions", { exact: true });
      await expect(more).toHaveCount(0);
      const row = screen.getByRole("link", { name: "Prune row 49" });
      const search = screen.getByRole("searchbox", { name: "Search sessions" });
      await row.press("Shift+F10");
      await expect(screen.getByRole("menuitem", { name: "Delete session…" })).toBeVisible();

      if (input === "keyboard") {
        const next = {
          timestamp: "2026-12-22T00:00:00Z",
          type: "response_item",
          payload: {
            type: "message",
            role: "user",
            content: [{ type: "input_text", text: "Trim again." }],
          },
        };

        appendFileSync(
          path.join(fleet.directory, ".codex/sessions", `rollout-${pruneId(49)}.jsonl`),
          JSON.stringify(next) + "\n",
        );
      }

      const title = "Check the apple trees";

      recordCodexSession(fleet.directory, {
        startedAt: "2026-12-21T01:00",
        prompt: title + ".",
      });
      await expect(more).toBeAttached({ timeout: 90_000 });
      await expect(
        screen.getByRole("status").filter({ hasText: `${onePage + 1} sessions` }),
      ).toBeVisible();
      const added = browser.locator(`a[href="/sessions/${recorded.id}"]`);
      await browser.clock.runFor(6_000);
      await expect(added).toHaveCount(0);
      await browser.keyboard.press("Escape");
      await expect(row).toBeFocused();

      if (input === "pointer") {
        const box = await row.boundingBox();

        if (!box) {
          throw new Error("Missing session row");
        }

        const x = box.x + box.width / 2;
        const y = box.y + box.height / 2;
        await browser.mouse.move(x, y);
        await browser.keyboard.press("/");
        await expect(search).toBeFocused();
        await browser.clock.runFor(3_000);
        await browser.mouse.move(x + 2, y);
      } else {
        await browser.clock.runFor(3_000);
        await browser.keyboard.press("Shift");
      }

      await browser.clock.runFor(3_000);
      await expect(added).toHaveCount(0);
      await browser.clock.runFor(2_100);
      await expect(added).toBeVisible();
      await expect(added).toHaveAccessibleName(title);
      await expect(input === "pointer" ? search : row).toBeFocused();

      if (input === "keyboard") {
        await expect(screen.getByRole("link", { name: /Prune row/ }).first()).toHaveAttribute(
          "aria-label",
          "Prune row 49",
        );
      }
    },
  );
}

const codexResponse = (payload: Schema.JsonObject) =>
  JSON.stringify({ timestamp: "2026-12-20T01:00:00Z", type: "response_item", payload });

const codexMessage = (role: string, type: string, text: string) =>
  codexResponse({ type: "message", role, content: [{ type, text }] });

const testLongSession = createOwnerTest((directory) => {
  const folder = path.join(directory, ".codex/sessions");
  const file = path.join(folder, `rollout-${recorded.id}.jsonl`);
  recordCodexSession(directory);

  const pruned = Array.from({ length: 110 }, (_, index) => index + 1).flatMap((tree) => [
    codexResponse({
      type: "function_call",
      name: "exec_command",
      arguments: JSON.stringify({ cmd: `prune --tree=${tree}` }),
      call_id: `tree_${tree}`,
    }),
    codexResponse({ type: "function_call_output", call_id: `tree_${tree}`, output: "pruned" }),
  ]);

  const added = [
    codexMessage("user", "input_text", "Prune every tree."),
    ...pruned,
    codexMessage("assistant", "output_text", "Every tree is pruned."),
  ];

  const log = readFileSync(file, "utf8").replace("passed\\n", "passed\\n".repeat(1500));
  writeFileSync(file, `${log.trimEnd()}\n${added.join("\n")}\n`);
});

testLongSession(
  "[deterministic] the last Show more in a session and in a long output keeps keyboard focus there",
  async ({ fleet, browser, screen }) => {
    await browser.goto(`${fleet.url}/sessions`);
    const session = screen.getByRole("link", { name: /Find the failing revision/ });
    await waitUntilCollected(browser, session);
    await session.click();

    const more = screen.getByRole("button", { name: "Show more", exact: true });
    await expect(more).toBeVisible();
    await expect(screen.getByText("Every tree is pruned.")).toBeHidden();
    await more.press("Enter");
    await expect(more).toBeHidden();
    await expect(screen.getByText("Every tree is pruned.")).toBeAttached();
    await expect
      .poll(() => browser.evaluate("document.activeElement.textContent"))
      .toMatch(/^110 tool calls/);

    await screen.getByRole("button", { name: /1 tool call/ }).click();
    await screen.getByRole("button", { name: /test --revision/ }).click();
    const output = screen.getByRole("region", { name: "Output" });
    const rest = screen.getByRole("button", { name: /^Show more, .* characters left/ });
    await rest.press("Enter");
    await expect(rest).toBeHidden();
    await expect(output).toBeFocused();
  },
);

testCodexSession(
  "[deterministic] repositories become projects that their existing sessions join",
  async ({ fleet, browser, screen }) => {
    await browser.goto(`${fleet.url}/sessions`);
    const session = screen.getByRole("link", { name: /Find the failing revision/ });
    await waitUntilCollected(browser, session);
    await expect(session).toContainText("No project");

    await openPage(screen, "Projects");
    await button(screen, "Create from repositories").click();
    const dialog = screen.getByRole("dialog", { name: "Create projects from repositories" });
    await expect(dialog.getByRole("listitem").first()).toContainText("1 session");
    await dialog.getByRole("checkbox", { name: /^clean-project/ }).check();
    await dialog.getByRole("checkbox", { name: /^clone-project/ }).check();
    await button(screen, "Create 2 projects").click();
    await expect(dialog).toBeHidden();
    await expect(link(screen, "clone-project")).toBeVisible();
    await expect(screen.getByRole("heading", { name: "Projects", level: 1 })).toBeFocused();

    await openPage(screen, "Sessions");
    await expect(session).toContainText("clean-project");

    await openPage(screen, "Projects");
    await link(screen, "clean-project").click();
    await expect(
      screen
        .getByRole("main")
        .getByRole("link", { name: /^(Recent sessions|Sessions)$/ })
        .last(),
    ).toBeVisible();
    await browser.goto(`${await browser.url()}?tab=sessions&period=week`);
    await session.click();
    await expect(screen.getByRole("heading", { name: /Find the failing revision/ })).toBeVisible();
    await link(screen, "Back to project").click();
    await expect(browser).toHaveURL(/tab=sessions&period=week/);
  },
);

testCodexSession(
  "[deterministic] moving a session without a project links its repository",
  async ({ fleet, browser, screen }) => {
    await browser.goto(`${fleet.url}/projects`);
    await createProject(screen, "Orchard");
    await openPage(screen, "Sessions");
    const session = screen.getByRole("link", { name: /Find the failing revision/ });
    await waitUntilCollected(browser, session);
    await session.click();

    await button(screen, "Session options").click();
    await button(screen, "Move to a project…").click();
    const dialog = await actionConfirmation(screen, /^Move session/);
    await dialog.getByRole("combobox", { name: "Project" }).selectOption({ label: "Orchard" });
    await expect(dialog.getByRole("checkbox", { name: /clean-project/ })).toBeChecked();
    await dialog.getByRole("button", { name: "Move session" }).click();
    await expect(dialog).toBeHidden();
    await expect(screen.getByText("Orchard", { exact: true })).toBeVisible();

    await openPage(screen, "Projects");
    await link(screen, "Orchard").click();
    await projectReposTab(screen, 1).click();
    await expect(screen.getByRole("link", { name: /^clean-project on E2E machine/ })).toBeVisible();
  },
);

testOwner(
  "[deterministic] a session the agent collected on its own can be found, read, filtered, counted and deleted",
  async ({ fleet, browser, screen }) => {
    await browser.goto(`${fleet.url}/projects`);
    await createProject(screen, "Orchard");
    await linkRepository(screen, "clean-project");
    await projectReposTab(screen, 1).click();
    await expect(screen.getByRole("link", { name: /^clean-project on E2E machine/ })).toBeVisible();
    recordCodexSession(fleet.directory);

    const session = screen.getByRole("link", { name: /Find the failing revision/ });
    await openPage(screen, "Sessions");
    await waitUntilCollected(browser, session);
    await chooseLayout(screen, "Regular");
    await expect(session).toContainText("Fixed by switching to revision two.");

    await button(screen, "Search sessions").click();
    await screen.getByRole("searchbox", { name: "Search sessions" }).fill("result_50%/end.ts");
    await expect(session).toContainText("Result_50%/end.ts");
    expect(await browser.url()).toBe(`${fleet.url}/sessions`);
    await session.click();
    await expect(screen.getByText("Match 1 of 1")).toBeVisible();
    await expect(screen.getByRole("region", { name: "Output" })).toContainText(
      "failed Result_50%/end.ts",
    );
    await browser.reload();
    await expect(screen.getByRole("region", { name: "Output" })).toContainText(
      "failed Result_50%/end.ts",
    );

    await link(screen, "Timeline").click();
    const command = screen.getByRole("button", { name: /^exec_command/ });
    await command.click();
    await browser.setViewport({ width: 390, height: 500 });
    await browser.reload();
    const step = screen.getByRole("region", { name: "Step contents" });
    await expect(step).toContainText("failed Result_50%/end.ts");
    await expect(command).toBeInViewport();
    await browser.setViewport({ width: 1440, height: 1000 });
    await link(screen, "Open in conversation").click();
    await expect(step).toBeHidden();
    await expect(screen.getByText("Fixed by switching to revision two.")).toBeVisible();

    await link(screen, "All sessions").click();
    await expect(session).toBeVisible();
    await browser.goto(`${fleet.url}/sessions?agents=["codex","claude-code"]`);
    await expect(session).toBeVisible();
    const firstDay = screen.getByRole("heading", { level: 2 }).first();
    const place = async () => (await firstDay.boundingBox())?.y;
    const closed = await place();
    await button(screen, "Filters, 2 active").click();
    await button(screen, "Project").click();
    await screen.getByRole("button", { name: /^Orchard/, pressed: false }).click();
    await expect(screen.getByRole("button", { name: /^Orchard/, pressed: true })).toBeVisible();
    await expect(session).toBeVisible();
    expect(await place()).toBe(closed);
    await button(screen, "Project, back to all filters").click();
    await button(screen, "Provider, 2 active").click();
    await expect(screen.getByRole("button", { name: /^Claude/, pressed: true })).toBeVisible();
    await screen.getByRole("button", { name: /^Codex/, pressed: true }).click();
    await browser.keyboard.press("Escape");
    await expect(button(screen, "Remove filter: Orchard, project")).toBeVisible();
    await expect(screen.getByText("No sessions match.")).toBeVisible();
    await expect
      .poll(async () => new URL(await browser.url()).searchParams.get("agents"))
      .toBe('["claude-code"]');
    await browser.reload();
    await expect(screen.getByText("No sessions match.")).toBeVisible();
    await button(screen, "Show all sessions").click();
    await expect(session).toBeVisible();

    await browser.goto(`${fleet.url}/usage?from=2026-12-19&to=2026-12-21`);
    const usage = screen.getByRole("row", { name: /Orchard/ });
    await expect(usage).toContainText("120");
    await usage.getByRole("button", { name: "Show only Orchard" }).click();
    await expect(screen.getByRole("row", { name: /example/ })).toContainText("120");
    const filteredUsage = await browser.url();
    await session.click();
    await link(screen, "Back to Usage").click();
    await expect.poll(() => browser.url()).toBe(filteredUsage);
    await expect(screen.getByRole("row", { name: /example/ })).toContainText("120");

    await browser.goto(`${fleet.url}/sessions`);
    await session.click();

    await openSettings(screen, "Sessions");
    await button(screen, "E2E machine").click();
    const codex = collectionSwitch(screen, "Codex");
    await codex.uncheck();
    await expect(screen.getByText("Saved")).toBeVisible();
    await browser.reload();
    await button(screen, "E2E machine").click();
    await expect(codex).not.toBeChecked();
    await openPage(screen, "Sessions");
    await session.click();

    await button(screen, "Session options").click();
    await button(screen, "Delete session…").click();
    const dialog = await actionConfirmation(screen, /^Delete session/);
    await dialog.getByRole("button", { name: "Delete session", exact: true }).click();
    await expect(screen.getByRole("heading", { name: "No sessions yet" })).toBeVisible();
  },
);

const request = "Find the failing `revision`.\n\n```ts\nconst revision = 2;\n```";
const reply = `Fixed 🐸\n\n> [!CAUTION]\n> Caution: the lid is hot.\n\n${"- Switched to **revision** two.\n".repeat(700)}The end.`;

const thread = "0a7c3e52-5d1f-4b0e-8a39-6f2b1c9d4e70";
const threadLink = `https://app.t3.codes/threads/shed/${thread}`;

const testPhoneSearch = createOwnerTest((directory) => {
  const longReply = Array.from({ length: 100 }, (_, line) => `Check tree ${line} for damage.`).join(
    "\n\n",
  );

  recordCodexSession(directory, { reply: longReply });
  recordCodexSession(directory, {
    id: "9116d12a-6752-4aca-bd93-112eed3ff6f1",
    startedAt: "2026-12-20T00:10",
    prompt: "Check the orchard.",
    reply: longReply,
  });

  const notice = codexMessage(
    "user",
    "input_text",
    `[T3 Code: the agent in T3 thread "${thread}" sent this message, not the user.]\n\nCheck the shed too.`,
  );

  appendFileSync(
    path.join(directory, ".codex/sessions", `rollout-${recorded.id}.jsonl`),
    `${notice}\n`,
  );
});

testPhoneSearch(
  "[deterministic] phone search stays within reach while reading with and without prompt steps",
  async ({ fleet, browser, screen }) => {
    const search = button(screen, "Search this session");
    const input = screen.getByRole("searchbox", { name: "Search this session" });
    const done = button(screen, "Done searching");
    const steps = button(screen, "Your next prompt");
    const position = () => browser.evaluate<number>("window.scrollY");
    const paragraph = screen.getByText("Check tree 35 for damage.");

    for (const [title, hasSteps] of [
      [/Check the orchard/, false],
      [/Find the failing revision/, true],
    ] as const) {
      await browser.setViewport({ width: 390, height: 844 });
      await browser.goto(`${fleet.url}/sessions`);
      const session = screen.getByRole("link", { name: title });
      await waitUntilCollected(browser, session);
      await session.click();
      await expect(paragraph).toBeAttached();

      if (hasSteps) {
        await expect(steps).toBeVisible();
      } else {
        await expect(steps).toBeHidden();

        const gap = await browser.evaluate<number>(`(() => {
          const tabs = document.querySelector('nav[aria-label="Session view"]');
          const first = document.querySelector('main [aria-label="Copy prompt"]').closest('[tabindex]');
          return first.getBoundingClientRect().top - tabs.getBoundingClientRect().bottom;
        })()`);

        expect(gap).toBeGreaterThanOrEqual(44);
        expect(gap).toBeLessThan(100);
      }

      for (const percent of [175, 200]) {
        await browser.evaluate(`document.documentElement.style.fontSize="${percent}%"`);
        await expect(search).toBeInViewport({ ratio: 1 });

        if (hasSteps) {
          await expect(steps).toBeInViewport({ ratio: 1 });
        }

        expect(
          await browser.evaluate<number>("document.documentElement.scrollWidth - innerWidth"),
        ).toBe(0);
      }

      await browser.evaluate("document.documentElement.style.fontSize=''");
      await browser.keyboard.press("/");
      await expect(input).toBeFocused();
      await browser.keyboard.press("Tab");
      await expect(done).toBeFocused();
      await browser.keyboard.press("Shift+Tab");
      await expect(input).toBeFocused();
      await browser.keyboard.press("Shift+Tab");
      await expect(link(screen, "Timeline")).toBeFocused();
      await expect(input).toBeHidden();
      await browser.keyboard.press("/");
      await expect(input).toBeFocused();
      await browser.keyboard.press("Tab");
      await expect(done).toBeFocused();
      await browser.keyboard.press("Tab");
      await expect(button(screen, "Copy prompt").first()).toBeFocused();
      await expect(input).toBeHidden();
      await browser.evaluate("window.scrollTo(0, 1400)");
      await expect.poll(position).toBe(1400);
      const before = await paragraph.boundingBox();
      await expect(search).toBeInViewport({ ratio: 1 });
      await search.tap();
      await expect(input).toBeFocused();
      await expect(input).toBeInViewport({ ratio: 1 });
      expect((await input.boundingBox())?.width).toBe(358);
      expect(await paragraph.boundingBox()).toEqual(before);
      await input.fill("tree");
      await button(screen, "Next match").press("Escape");
      await expect(input).toBeFocused();
      await expect(input).toHaveValue("");
      await input.fill("tree");
      await done.press("Escape");
      await expect(input).toBeFocused();
      await expect(input).toHaveValue("");
      await done.tap();
      await expect(search).toBeInViewport({ ratio: 1 });
      await expect.poll(position).toBe(1400);
      expect(await paragraph.boundingBox()).toEqual(before);

      if (!hasSteps) {
        for (const [width, height] of [
          [390, 844],
          [844, 390],
          [1280, 680],
        ] as const) {
          await browser.setViewport({ width, height });
          await expect(search).toBeInViewport({ ratio: 1 });
          const pinned = await search.boundingBox();
          const line = await paragraph.boundingBox();

          if (!line || !pinned) {
            throw new Error("Missing paragraph or search button");
          }

          expect(pinned.x + pinned.width).toBeGreaterThanOrEqual(width - 32);
          const x = line.x + 2;
          const y = pinned.y + pinned.height / 2;
          await browser.evaluate(`window.scrollBy(0, ${line.y + line.height / 2 - y})`);
          await browser.evaluate(`document.addEventListener("click", event => {
            event.target.setAttribute("data-tapped", String(innerWidth));
          }, { once: true })`);
          await screen.tapAt({ x, y });
          await expect(paragraph).toHaveAttribute("data-tapped", String(width));
          await browser.mouse.move(x, y);
          await browser.mouse.down();

          try {
            await browser.mouse.move(x + 145, y);
          } finally {
            await browser.mouse.up();
          }

          expect(await browser.evaluate<string>("window.getSelection().toString()")).toContain(
            "Check tree 35",
          );
        }
      }
    }
  },
);

const testThread = createOwnerTest((directory) => {
  recordCodexSession(directory);

  const calls = [
    {
      type: "function_call",
      name: "mcp__t3-code__t3_thread_list",
      arguments: "{}",
      call_id: "call_threads",
    },
    {
      type: "function_call_output",
      call_id: "call_threads",
      output: JSON.stringify({ threads: [], currentThreadId: thread }),
    },
  ];

  appendFileSync(
    path.join(directory, ".codex/sessions", `rollout-${recorded.id}.jsonl`),
    calls
      .map((payload) => ({ timestamp: "2026-12-20T00:00:09Z", type: "response_item", payload }))
      .map((line) => `${JSON.stringify(line)}\n`)
      .join(""),
  );

  const answer = { thread: { threadId: thread, title: "Mend the shed pump", link: threadLink } };
  const programs = path.join(directory, ".local/bin");
  mkdirSync(programs, { recursive: true });
  writeFileSync(
    path.join(programs, "t3"),
    `#!/bin/sh
case "$*" in
  --version) echo "t3 v0.1.17" ;;
  "thread show ${thread} --json --messages 0") echo '${JSON.stringify(answer)}' ;;
  *) exit 1 ;;
esac
`,
    { mode: 0o755 },
  );
});

testThread(
  "[deterministic] a session from T3 Code takes its thread's title and opens the thread, and its machine shows T3's version",
  async ({ fleet, browser, screen }) => {
    await browser.goto(`${fleet.url}/sessions`);
    const session = screen.getByRole("link", { name: /Mend the shed pump/ });
    await expect(session).toBeVisible({ timeout: 90_000 });
    await session.click();
    await expect(screen.getByRole("link", { name: /^Open in T3 Code/ })).toHaveAttribute(
      "href",
      threadLink,
    );

    await openPage(screen, "Fleet");
    await link(screen, "E2E machine").click();
    await expect(screen.getByText("0.1.17", { exact: true })).toBeVisible();
  },
);

const testLongReply = createOwnerTest((directory) => {
  const rules = Array.from({ length: 40 }, (_, index) => `Rule ${index + 1}: tend the orchard.`);
  recordCodexSession(directory, {
    prompt: `<system-reminder>\n${rules.join("\n")}\n</system-reminder>\n\n${request}`,
    reply,
  });
});

testLongReply(
  "[deterministic] a search opens the closed block its match is in, and prompts and long replies copy as they were written, even while code colours can't load, and a match in code stays uncoloured",
  async ({ fleet, browser, screen }) => {
    const clipboard = () => browser.evaluate<string>("navigator.clipboard.readText()");
    const codeColours = /\/codeTokens-[^/]*\.js$/;
    const blocked = browser.waitForRequest(codeColours);
    await browser.route(codeColours, (route) => route.abort());

    await browser.goto(`${fleet.url}/sessions`);
    const session = screen.getByRole("link", { name: /Find the failing `revision`/ });
    await waitUntilCollected(browser, session);
    await session.click();
    const rule = screen.getByText("Rule 33", { exact: true });
    await expect(screen.getByText("const revision = 2;")).toBeVisible();
    await expect(rule).toBeHidden();

    await browser.evaluate(`(() => {
      const leaves = [...document.querySelectorAll("section [data-from]:not(details *)")];
      const last = leaves.at(-1);
      getSelection().setBaseAndExtent(leaves[0], 0, last, last.childNodes.length);
    })()`);
    await browser.keyboard.press("ControlOrMeta+c");
    expect(await clipboard()).toBe(request);

    await button(screen, "Copy reply").click();
    await expect.poll(clipboard).toBe(reply);

    await link(screen, "All sessions").click();
    await button(screen, "Search sessions").click();
    await screen.getByRole("searchbox", { name: "Search sessions" }).fill("rule 33");
    await expect(session).toContainText("Rule 33");
    await session.click();
    await expect(rule).toBeInViewport();

    await link(screen, "All sessions").click();
    await screen.getByRole("searchbox", { name: "Search sessions" }).fill("caution");
    await expect(session).toContainText(/caution/i);
    await session.click();
    await expect
      .poll(() =>
        browser.evaluate<string>(
          "document.querySelector('mark[data-current]')?.closest('p')?.textContent",
        ),
      )
      .toBe("Caution");

    await blocked;
    await browser.unroute(codeColours);
    await browser.reload();
    await expect
      .poll(() => browser.evaluate<string[]>("[...CSS.highlights.keys()]"))
      .toContain("code-keyword");

    await link(screen, "All sessions").click();
    await button(screen, "Search sessions").click();
    await screen.getByRole("searchbox", { name: "Search sessions" }).fill("const revision");
    await expect(session).toContainText("const revision");
    await session.click();
    await expect(browser.locator("mark[data-current]")).toHaveText("const revision");
    await expect
      .poll(() => browser.evaluate<number>("CSS.highlights.get('code-number')?.size ?? 0"))
      .toBeGreaterThan(0);

    const colouredMatches = await browser.evaluate<string[]>(
      "[...CSS.highlights.values()].flatMap((ranges) => [...ranges]).filter(({ startContainer }) => startContainer.parentElement.closest('mark')).map(({ startContainer }) => startContainer.data)",
    );

    expect(colouredMatches).toEqual([]);
  },
);

testOwner(
  "[deterministic] DeepSeek collection reports known tokens and can stop independently on one machine",
  async ({ fleet, browser, screen }) => {
    const folder = path.join(
      fleet.directory,
      ".dsh/sessions/orchard/0f8fad5b-d9cb-469f-a165-70867728950e",
    );

    mkdirSync(folder, { recursive: true });
    const log = readFileSync("apps/agent/tests/fixtures/deepseek.jsonl", "utf8");
    writeFileSync(
      path.join(folder, "session.v4.jsonl"),
      log.replaceAll("/orchard/api", fixturePaths(fleet.directory).clean),
    );

    await browser.goto(`${fleet.url}/sessions`);
    const session = screen.getByRole("link", { name: /Count the mangoes/ });
    await waitUntilCollected(browser, session);
    await session.click();
    await expectSessionUsage(browser, screen, /At least 520 tokens/);
    await openSettings(screen, "Sessions");
    await button(screen, "E2E machine").click();
    const deepseek = collectionSwitch(screen, "DeepSeek");
    await expect(deepseek).toBeChecked();
    await deepseek.uncheck();
    await expect(screen.getByText("Saved")).toBeVisible();
    await browser.reload();
    await button(screen, "E2E machine").click();
    await expect(deepseek).not.toBeChecked();
    await expect(collectionSwitch(screen, "Codex")).toBeChecked();
  },
);

const testZcode = createOwnerTest((directory) => {
  const folder = path.join(directory, ".zcode/cli/db");
  mkdirSync(folder, { recursive: true });
  const db = new DatabaseSync(path.join(folder, "db.sqlite"));

  try {
    db.exec(readFileSync("apps/agent/tests/fixtures/activity/zcode.sql", "utf8"));
  } finally {
    db.close();
  }
});

testZcode(
  "[deterministic] ZCode sessions are searchable and collection can be switched off for one machine",
  async ({ fleet, browser, screen }) => {
    await browser.goto(`${fleet.url}/sessions`);
    const session = screen.getByRole("link", { name: /Fruit trees/ });
    await waitUntilCollected(browser, session);
    await button(screen, "Search sessions").click();
    await screen.getByRole("searchbox", { name: "Search sessions" }).fill("Saved the count");
    await expect(session).toContainText("Saved the count");
    await session.click();
    await expect(screen.getByText("Saved the count.", { exact: true })).toBeVisible();
    await openSettings(screen, "Sessions");
    await button(screen, "E2E machine").click();
    const zcode = collectionSwitch(screen, "ZCode");
    await expect(zcode).toBeChecked();
    await zcode.uncheck();
    await expect(screen.getByText("Saved")).toBeVisible();
    await browser.reload();
    await button(screen, "E2E machine").click();
    await expect(zcode).not.toBeChecked();
    await button(screen, "E2E clone machine").click();
    await expect(
      screen.getByRole("checkbox", { name: /ZCode sessions on E2E clone machine/ }),
    ).toBeChecked();
    await expect(collectionSwitch(screen, "OpenCode")).toBeChecked();
    await button(screen, "E2E machine").click();
    await button(screen, "All off for E2E machine").click();
    await expect(button(screen, "All on for E2E machine")).toBeEnabled();
    await button(screen, "E2E machine").click();
    await expect(collectionSwitch(screen, "OpenCode")).not.toBeChecked();
    await button(screen, "All on for E2E machine").click();
    await expect(zcode).toBeChecked();
    await expect(button(screen, "All off for E2E machine")).toBeEnabled();
    await browser.reload();
    await button(screen, "E2E machine").click();
    await expect(zcode).toBeChecked();
  },
);

testOwner(
  "[deterministic] Grok shows the recorded title and reconciled usage in the session reader",
  async ({ fleet, browser, screen }) => {
    const project = path.join(fleet.directory, ".cursor/projects/orchard");
    const id = "agent-11111111-1111-4111-8111-111111111111";
    const store = path.join(project, "sdk-agent-store/local");
    const folder = path.join(project, "agent-transcripts", id);
    mkdirSync(store, { recursive: true });
    mkdirSync(folder, { recursive: true });
    const index = new DatabaseSync(path.join(store, "index.db"));

    try {
      index.exec(readFileSync("apps/agent/tests/fixtures/grok-build.sql", "utf8"));
      writeFileSync(
        path.join(folder, `${id}.jsonl`),
        readFileSync("apps/agent/tests/fixtures/grok-build.jsonl"),
      );
      await browser.goto(`${fleet.url}/sessions`);
      const session = screen.getByRole("link", { name: /Lemon harvest/ });
      await waitUntilCollected(browser, session);
      await session.click();
      await expectSessionUsage(browser, screen, /200 tokens/);
      await expect(screen.getByText(/There are 17 lemons\./)).toBeVisible();
      await openSettings(screen, "Sessions");
      await button(screen, "E2E machine").click();
      const grok = collectionSwitch(screen, "Grok");
      await expect(grok).toBeChecked();
      await grok.uncheck();
      await expect(screen.getByText("Saved")).toBeVisible();
      await browser.reload();
      await button(screen, "E2E machine").click();
      await expect(grok).not.toBeChecked();
      await expect(collectionSwitch(screen, "DeepSeek")).toBeChecked();
    } finally {
      index.close();
    }
  },
);

testOwner(
  "[deterministic] Sessions and Usage fit a 320 px screen with text at twice its size",
  async ({ fleet, browser, screen }) => {
    recordCodexSession(fleet.directory, {
      startedAt: yesterday(),
      prompt: "Prune the orchard before spring.",
      reply: "The orchard is pruned.",
    });

    await browser.setViewport({ width: 320, height: 640 });
    await browser.goto(`${fleet.url}/sessions`);
    await waitUntilCollected(browser, screen.getByRole("link", { name: /Prune the orchard/ }));
    await expect(screen.getByRole("heading", { name: /Yesterday/ })).toBeVisible();
    await browser.evaluate(`document.documentElement.style.fontSize = "200%"`);

    const width = () => browser.evaluate<number>("document.documentElement.scrollWidth");
    await expect.poll(width).toBe(320);

    await button(screen, "Search sessions").click();
    await screen.getByRole("searchbox", { name: "Search sessions" }).fill("ERR_MODULE_NOT_FOUND");
    await expect(screen.getByText(`No sessions match "ERR_MODULE_NOT_FOUND".`)).toBeVisible();
    await expect.poll(width).toBe(320);

    await browser.goto(`${fleet.url}/usage`);
    await expect(screen.getByRole("region", { name: "Usage overview" })).toBeVisible();
    await browser.evaluate(`document.documentElement.style.fontSize = "200%"`);
    await expect.poll(width).toBe(320);
  },
);

testOwner(
  "[deterministic] trying again after a failed load shows the try and keeps the keyboard's place",
  async ({ fleet, browser, screen }) => {
    await browser.goto(`${fleet.url}/projects`);
    await createProject(screen, "Orchard");
    const project = new URL(await browser.url());
    project.searchParams.set("tab", "sessions");

    const focused = () =>
      browser.evaluate<string>(`() => {
        const { activeElement } = document;
        return activeElement.getAttribute("aria-label") ?? activeElement.textContent.trim();
      }`);

    for (const { address, place } of [
      { address: `${fleet.url}/sessions`, place: "Sessions" },
      { address: project.href, place: "Sessions" },
      { address: `${fleet.url}/sessions/${recorded.id}`, place: "Session" },
      { address: `${fleet.url}/library`, place: "Library" },
      { address: `${fleet.url}/settings/clients`, place: "Clients" },
    ]) {
      await browser.route(/\/client\/$/, (route) => route.abort());
      await browser.goto(address);
      const again = button(screen, "Try again").first();
      await expect(again).toBeVisible();

      await again.focus();
      await browser.keyboard.press("Enter");
      await expect(button(screen, "Trying again…")).toBeVisible();
      await expect(again).toBeVisible();
      expect(await focused()).toBe("Try again");

      await browser.unroute(/\/client\/$/);
      await browser.keyboard.press("Enter");
      await expect(button(screen, "Trying again…")).toBeHidden();
      await expect.poll(focused).toBe(place);
    }
  },
);
