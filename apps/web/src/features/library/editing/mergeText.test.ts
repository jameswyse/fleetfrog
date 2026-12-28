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

test("adjacent replacements combine but insertions beside changes need review", () => {
  assert.equal(combine("A\nB", "a\nB", "A\nb"), "a\nb");
  assert.equal(combine("A\nB", "X\nA\nB", "a\nB"), null);
  assert.equal(combine("A\nB", "B", "A\nb"), null);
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

test("a shift between matching line counts still needs review", () => {
  assert.equal(combine("A\nB\nC\n", "X\nA\nC\n", "a\nB\nC\n"), null);
  assert.equal(
    combine(
      "Buy milk\nCall Sam\nBook van\n",
      "Call Sam\nBook van\nPay rent\n",
      "Buy milk\nCall Sam at 3\nBook a large van\n",
    ),
    null,
  );
});

test("an inserted blank line stays separate from a carriage return", () => {
  assert.equal(combine("A\nB\nC", "A\n\nB\nC", "A\rB\nc"), "A\r\r\nB\nc");
});

test("a shared replacement beside an insertion and deletion needs review", () => {
  assert.equal(combine("A\nB\nC\nD\n", "A\nX\nb\nC\n", "A\nb\nc\nD\n"), null);
  assert.equal(combine("A\nB\nC\nD", "A\nb\nc\nD", "A\nX\nb\nC"), null);
});

test("a matching status in a new section cannot stand in for the draft edit", () => {
  assert.equal(
    combine("## Alice\nPending\n", "## Alice\nDone\n", "## Alice\nCancelled\n\n## Bob\nDone\n"),
    null,
  );
});

test("an inserted section with the original status cannot receive another section's edit", () => {
  assert.equal(
    combine("## Alice\nPending\n", "## Alice\nDone\n", "## Alice\nCancelled\n\n## Bob\nPending\n"),
    null,
  );
});

test("a surviving draft cannot insert the same task again after a lost reply", () => {
  const saved = "Buy milk\nCall Sam at 3\n";
  const replay = combine("Call Sam\n", "Buy milk\nCall Sam\n", saved);
  assert(replay === null || replay === saved);
});

test("replaying a merged draft keeps the saved version or asks for review", () => {
  const base = "Plan\n\nCall Sam\n";
  const draft = "Plan\nBuy milk\n\nCall Sam\n";
  const saved = combine(base, draft, "Plan\n\nCall Sam at 3\n");
  assert.equal(saved, "Plan\nBuy milk\n\nCall Sam at 3\n");
  assert(saved !== null);
  const replay = combine(base, draft, saved);
  assert(replay === null || replay === saved);
});

test("a heading insertion and a conflicting rewrite keep both complete alternatives for review", () => {
  const draft = "# May\n## Plan\nDone\n";
  const latest = "## Schedule\nCancelled\n";
  const parts = mergeText({ base: "## Plan\nPending\n", draft, latest });
  const review = { version: 3, position: 0, sha256: "", parts };
  assert.equal(chosenText({ ...review, choices: [] }), null);
  assert.equal(chosenText({ ...review, choices: parts.map(() => "draft") }), draft);
  assert.equal(chosenText({ ...review, choices: parts.map(() => "latest") }), latest);
});

test("swapping headings cannot move a status edit to someone else", () => {
  const base = "Alice\nPending\n---\nBob\nWaiting";
  const draft = "Alice\nDone\n---\nBob\nWaiting";
  const latest = "Bob\nPending\n---\nAlice\nCancelled";
  assert.equal(combine(base, draft, latest), null);
  assert.equal(combine(base, latest, draft), null);
});

test("appending to an unterminated line beside another change asks before combining", () => {
  assert.equal(combine("A\nB", "A\nB\nC", "a\nB"), null);
});
