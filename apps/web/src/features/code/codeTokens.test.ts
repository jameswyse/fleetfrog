import { assert, test } from "ubqtest";

import { codeColours } from "./codeTokens.ts";

test("markup with an unclosed tag above indented words is read within the time limit", () => {
  const written = `<p>Shown when level <limit\n${"    and\n".repeat(16)}</p>`;

  for (const language of ["html", "xml", "svg", "vue"]) {
    assert.deepEqual(codeColours(written, language), []);
  }
});

test("a log keeps each timestamp in one colour whatever its fence is called", () => {
  const line = "2026-12-21T04:12:09Z WARN row 88 skipped";

  for (const language of ["log", "console", null]) {
    assert.deepEqual(
      codeColours(line, language).map(({ from, to }) => line.slice(from, to)),
      ["WARN"],
    );
  }
});

test("code with a gap no indentation would leave is shown plain", () => {
  const code = `const pear = 1;\n${"tree".repeat(200)}${"          \n".repeat(200)}`;

  assert.deepEqual(codeColours(code, "js"), []);
  assert(codeColours("const pear = 1;", "js").length > 0);
});
