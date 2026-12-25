import { assert, test } from "ubqtest";

import { followBlocks } from "./followBlocks.ts";
import { readMarkdown } from "./readMarkdown.ts";

import type { FollowedDocument } from "./followBlocks.ts";

const read = (source: string, previous: FollowedDocument | null = null) =>
  followBlocks(readMarkdown(source), previous);

const keysOf = ({ document, keys }: FollowedDocument) =>
  document.blocks.map((block) => keys.get(block));

const changedText = ({ keys, changed }: FollowedDocument) =>
  Array.from(keys).flatMap(([block, key]) =>
    changed.has(key) && "_tag" in block ? [JSON.stringify(block)] : [],
  );

const document = [
  "# Lid",
  "First",
  "Second",
  "```mermaid\ngraph TD\n```",
  "<details><summary>Notes</summary>\n\nOld note\n\n</details>",
  "Last",
];

const joined = (blocks: ReadonlyArray<string>) => blocks.join("\n\n");

test("blocks above, below and moved around a change stay the same blocks", () => {
  const before = read(joined(document));
  const [title, first, second, diagram, notes, last] = keysOf(before);

  const inserted = read(joined(["# Lid", "New", ...document.slice(1)]), before);
  assert.deepEqual(keysOf(inserted).toSpliced(1, 1), [title, first, second, diagram, notes, last]);
  assert.equal(changedText(inserted).length, 1);
  assert.match(changedText(inserted)[0] ?? "", /"New"/);

  const moved = read(
    joined([...document.slice(3, 5), ...document.slice(0, 3), ...document.slice(5)]),
    before,
  );

  assert.deepEqual(keysOf(moved), [diagram, notes, title, first, second, last]);
  assert.deepEqual(changedText(moved), []);
});

test("an edited section stays the same section, and only what changed inside it is marked", () => {
  const before = read(joined(document));
  const section = "<details><summary>Notes</summary>\n\nNew note\n\n</details>";
  const other = "<details><summary>Other</summary>\n\nText\n\n</details>";
  const after = read(joined([...document.slice(0, 4), other, section, "Last"]), before);

  assert.equal(keysOf(after)[5], keysOf(before)[4]);
  assert.equal(changedText(after).filter((block) => block.includes("New note")).length, 1);
  assert.equal(changedText(after).filter((block) => block.includes("Other")).length, 1);
});

test("every block has its own key, even when several say the same thing", () => {
  const before = read("Same\n\nSame\n\n---\n\n---\n\nSame");
  const after = read("Same\n\n---\n\nSame\n\nSame\n\n---\n\nSame\n\nSame", before);

  assert.equal(new Set(keysOf(after)).size, 7);
});

test("a diagram that appears twice stays the same diagram when text is added around one", () => {
  const diagram = "```mermaid\ngraph TD\n```";
  const before = read(joined(["# Lift", diagram, "# Flow", diagram]));
  const after = read(joined(["# Lift", "Above", diagram, "Below", "# Flow", diagram]), before);

  assert.deepEqual(
    [0, 2, 4, 5].map((index) => keysOf(after)[index]),
    keysOf(before),
  );
  assert.equal(changedText(after).length, 2);
});

test("a section added between two alike keeps each one's own notes", () => {
  const notes = "<details><summary>Notes</summary>\n\nNone\n\n</details>";
  const before = read(joined(["# Alpha", notes, "# Bravo", notes]));
  const after = read(joined(["# Alpha", notes, "# New", notes, "# Bravo", notes]), before);

  assert.deepEqual(
    [0, 1, 4, 5].map((index) => keysOf(after)[index]),
    keysOf(before),
  );
});
