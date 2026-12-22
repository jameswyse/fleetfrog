import { assert, test } from "ubqtest";

import { summarise } from "./sessionSummary.ts";

const common = { at: null, model: null, turn: null };

const user = (body: string, at: string | null = null) => ({
  ...common,
  at,
  kind: "user" as const,
  body,
});

const empty = { startedAt: null, activeAt: null, prompts: 0, title: null, reply: null };

test("setup text around a prompt doesn't become the title or count as a prompt", () => {
  const summary = summarise(empty, [
    user("# AGENTS.md instructions for /orchard\n\n<INSTRUCTIONS>\nBe kind.\n</INSTRUCTIONS>"),
    user("<environment_context>\n<cwd>/orchard</cwd>\n</environment_context>"),
    user("<command-name>/clear</command-name>\n<command-message>clear</command-message>"),
    user("[Request interrupted by user]"),
    user("<system-reminder>\nToday.\n</system-reminder>\n\nPrune the\n  apple tree"),
    user("<div>Why does this render twice?</div>"),
  ]);

  assert.equal(summary.title, "Prune the apple tree");
  assert.equal(summary.prompts, 2);
});

test("a later batch keeps the first title and start and takes the latest reply", () => {
  const first = summarise(empty, [
    user("Water the pears", "2026-01-02T10:00:00.000Z"),
    { ...common, at: "2026-01-02T10:01:00Z", kind: "assistant", body: "Watering." },
  ]);

  const second = summarise(first, [
    user("And the plums", "2026-01-02T11:00:00.000Z"),
    { ...common, at: "not a date", kind: "assistant", body: "🍐".repeat(200) },
    { ...common, at: "2026-01-02T10:30:00.000Z", kind: "assistant", body: " \n" },
  ]);

  assert.deepEqual(second, {
    startedAt: "2026-01-02T10:00:00.000Z",
    activeAt: "2026-01-02T11:00:00.000Z",
    prompts: 2,
    title: "Water the pears",
    reply: "🍐".repeat(179) + "…",
  });
});

test("a long title ends after its last whole word and says it was shortened", () => {
  const titleOf = (prompt: string) => summarise(empty, [user(prompt)]).title;
  const words = "a".repeat(170);

  assert.equal(titleOf(`${words} reported now`), `${words} reported…`);
  assert.equal(titleOf(`${words} all reports`), `${words} all…`);
  assert.equal(titleOf(`See ${"🍐".repeat(180)}`), "See…");
  assert.equal(titleOf("x".repeat(181)), "x".repeat(179) + "…");
  assert.equal(titleOf("x".repeat(180)), "x".repeat(180));
});
