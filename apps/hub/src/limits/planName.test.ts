import { assert, test } from "ubqtest";

import { planName } from "./planName.ts";

test("plans have their public names, including ones reported by older agents", () => {
  const chatgpt = (plan: string | null) => planName("codex", plan);
  const claude = (plan: string | null) => planName("claude-code", plan);

  assert.deepEqual(["prolite", "pro", "promax", "plus", "team", "business"].map(chatgpt), [
    "ChatGPT Pro 100",
    "ChatGPT Pro 200",
    "ChatGPT Pro 500",
    "ChatGPT Plus",
    "ChatGPT Business",
    "ChatGPT Enterprise",
  ]);
  assert.deepEqual(["Claude Ultra", "Claude Max", "max", "pro"].map(claude), [
    "Ultra",
    "Max",
    "Max",
    "Pro",
  ]);
});

test("a Grok plan keeps the name Grok gives it", () => {
  assert.equal(planName("grok-build", "Pond Premium"), "Pond Premium");
});

test("a plan we don't know keeps a readable name, and an unreported one has none", () => {
  assert.equal(planName("codex", "pond_keeper"), "ChatGPT Pond keeper");
  assert.equal(planName("claude-code", "Claude Heron"), "Heron");
  assert.deepEqual([planName("codex", "unknown"), planName("claude-code", null)], [null, null]);
});
