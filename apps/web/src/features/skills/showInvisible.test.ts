import { assert, test } from "ubqtest";

import { showInvisible } from "./showInvisible.ts";

test("characters a reader can't see are replaced with their code", () => {
  for (const [hidden, shown] of [
    ["run\u200Bthis", "run⟦U+200B⟧this"],
    ["\uFEFF# Mulch", "⟦U+FEFF⟧# Mulch"],
    ["a\u202Eb", "a⟦U+202E⟧b"],
    ["a\u2028b", "a⟦U+2028⟧b"],
    ["a\u0000\u001Bb", "a⟦U+0000⟧⟦U+001B⟧b"],
    ["\u{E0041}", "⟦U+E0041⟧"],
  ] as const) {
    assert.equal(showInvisible(hidden), shown);
  }
});

test("ordinary text, line breaks, accents and emoji stay as they are", () => {
  const text = "# Mulch\r\n\tcafé, 日本語, שלום ☘️\n";
  assert.equal(showInvisible(text), text);
});
