import { assert, test } from "ubqtest";

import { followBlocks } from "./followBlocks.ts";
import { readMarkdown } from "./readMarkdown.ts";
import { tasksIn } from "./tasks.ts";
import { withTicks } from "./withTicks.ts";

import type { FollowedDocument } from "./followBlocks.ts";

const read = (source: string, previous: FollowedDocument | null = null) =>
  followBlocks(readMarkdown(source), previous);

const keysOf = ({ document, keys }: FollowedDocument) =>
  document.blocks.map((block) => keys.get(block));

const changedText = ({ keys, changed }: FollowedDocument) =>
  Array.from(keys).flatMap(([block, key]) =>
    changed.has(key) && "_tag" in block ? [JSON.stringify(block)] : [],
  );

test("a task ticked here isn't marked as a change when the saved tick arrives", () => {
  const source = "- [ ] Test the soil\n- [ ] Order the trees\n  - [ ] Pears";
  const before = read(source);
  const { outline } = tasksIn(before);

  const ticked = withTicks(before, [
    { index: 2, words: "Pears", unique: true, outline, done: true },
  ]);

  const saved = read(source.replace("- [ ] Pears", "- [x] Pears"), ticked);

  assert.deepEqual(keysOf(ticked), keysOf(before));
  assert.deepEqual(saved.document, ticked.document);
  assert.deepEqual(changedText(saved), []);
  assert.equal(
    changedText(read(source.replace("- [ ] Pears", "- [x] Pears"), before)).filter((block) =>
      block.startsWith('{"_tag":"ListItem"'),
    ).length,
    1,
  );
});

test("a task ticked again before it's saved shows its last mark", () => {
  const before = read("- [ ] Pears");
  const { outline } = tasksIn(before);
  const tick = { index: 0, words: "Pears", unique: true, outline };

  const shown = withTicks(before, [
    { ...tick, done: true },
    { ...tick, done: false },
  ]);

  assert.deepEqual(shown.document, before.document);
});
