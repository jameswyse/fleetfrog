import { assert, test } from "ubqtest";

import { codeColours, editColours, fileColours } from "./codeTokens.ts";

import type { EditedLine } from "../diff/editedLines.ts";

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

const colouredIn = (
  path: string,
  ...edited: ReadonlyArray<readonly [EditedLine["kind"], string]>
) => {
  const shown = edited.map(([, text]) => text).join("");

  return editColours(
    edited.map(([kind, text]) => ({ kind, text })),
    path,
  ).map(({ from, to, colour }) => `${colour}: ${shown.slice(from, to)}`);
};

test("an edit's old and new lines are each coloured as the file they came from", () => {
  assert.deepEqual(
    colouredIn(
      "src/pump.ts",
      ["same", "const low = 1;"],
      ["removed", "/* Lift slowly"],
      ["added", "/* Lift quickly"],
      ["removed", "   at first. */"],
      ["added", "   at last. */"],
      ["same", "const high = 2;"],
    ),
    [
      "keyword: const",
      "number: 1",
      "comment: /* Lift slowly",
      "comment: /* Lift quickly",
      "comment:    at first. */",
      "comment:    at last. */",
      "keyword: const",
      "number: 2",
    ],
  );
});

test("a comment left open in one part of a patch doesn't colour the next part", () => {
  assert.deepEqual(
    colouredIn("pump.ts", ["added", "/* Lift"], ["skipped", "stop()"], ["added", "const low = 1;"]),
    ["comment: /* Lift", "keyword: const", "number: 1"],
  );
});

test("a file of an unknown type is left plain", () => {
  assert.deepEqual(colouredIn("notes.pond", ["added", "const low = 1;"]), []);
});

test("a saved file is coloured by its extension, or by its name when it has none", () => {
  const colouredWords = (code: string, path: string) =>
    fileColours(code, path).map(({ from, to, colour }) => [code.slice(from, to), colour]);

  assert.deepEqual(colouredWords("import os  # pump", "tools/Pump.PY"), [
    ["import", "keyword"],
    ["# pump", "comment"],
  ]);
  assert.deepEqual(colouredWords("FROM alpine", "Dockerfile"), [["FROM", "keyword"]]);
  assert.deepEqual(colouredWords("import os  # pump", "notes.txt"), []);
});
