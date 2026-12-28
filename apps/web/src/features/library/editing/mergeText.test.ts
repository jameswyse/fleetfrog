import { assert, test } from "ubqtest";

import { chosenText } from "./draftMerge.ts";
import { mergeText } from "./mergeText.ts";

const combine = (base: string, draft: string, latest: string) =>
  chosenText({
    version: 2,
    position: 0,
    sha256: "",
    parts: mergeText({ base, draft, latest }),
    choices: [],
  });

test("separate edits combine, even on adjacent lines or at the start of a file", () => {
  assert.equal(combine("A\nB", "a\nB", "A\nb"), "a\nb");
  assert.equal(combine("A\nB", "X\nA\nB", "a\nB"), "X\na\nB");
  assert.equal(combine("A\nB", "B", "A\nb"), "b");
  assert.equal(combine("", "X", "X"), "X");
  assert.equal(combine("A\n", "A", "A\nB\n"), null);
  assert.equal(combine("A\n", "X\nA\n", "Y\nA\n"), null);
  assert.equal(combine("A\nB", "A\n", "A\nC"), null);
});

test("a choice changes only the overlapping lines", () => {
  const parts = mergeText({ base: "A\nB\nC", draft: "a\nb\nC", latest: "A\n2\n3" });
  const review = { version: 2, position: 0, sha256: "", parts };
  assert.equal(chosenText({ ...review, choices: [] }), null);
  assert.equal(chosenText({ ...review, choices: parts.map(() => "draft") }), "a\nb\n3");
  assert.equal(chosenText({ ...review, choices: parts.map(() => "latest") }), "a\n2\n3");
});

test("saving keeps the latest byte order mark, line endings and missing final newline", () => {
  assert.equal(combine("A\nB\nC", "a\nB\nC", "\uFEFFA\r\nB\r\nc"), "\uFEFFa\r\nB\r\nc");
  assert.equal(combine("A\nB\nC", "a\nB\nC", "A\rB\rc"), "a\rB\rc");
  assert.equal(combine("A\nB\nC", "A\nb\nC", "a\nB\r\nC"), "a\nb\r\nC");
  assert.equal(combine("A\nB\n", "a\nB\n", "A\nB"), "a\nB");
  assert.equal(combine("A\nB", "a\nB", "A\nb\n"), "a\nb\n");
});

test("insertions and deletions can shift unchanged lines without creating an overlap", () => {
  assert.equal(combine("A\nB\nC\n", "X\nA\nC\n", "a\nB\nC\n"), "X\na\nC\n");
  assert.equal(
    combine(
      "Buy milk\nCall Sam\nBook van\n",
      "Call Sam\nBook van\nPay rent\n",
      "Buy milk\nCall Sam at 3\nBook a large van\n",
    ),
    "Call Sam at 3\nBook a large van\nPay rent\n",
  );
});

test("an inserted blank line stays separate from a carriage return", () => {
  assert.equal(combine("A\nB\nC", "A\n\nB\nC", "A\rB\nc"), "A\r\r\nB\nc");
});

test("a shared replacement keeps insertions and deletions beside it", () => {
  assert.equal(combine("A\nB\nC\nD\n", "A\nX\nb\nC\n", "A\nb\nc\nD\n"), "A\nX\nb\nc\n");
  assert.equal(combine("A\nB\nC\nD", "A\nb\nc\nD", "A\nX\nb\nC"), "A\nX\nb\nc");
});
