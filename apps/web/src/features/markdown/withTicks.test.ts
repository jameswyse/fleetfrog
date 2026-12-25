import { assert, test } from "ubqtest";

import { followBlocks } from "./followBlocks.ts";
import { readMarkdown } from "./readMarkdown.ts";
import { tasksIn, tickOf } from "./tasks.ts";
import { withTicks } from "./withTicks.ts";

import type { FollowedDocument } from "./followBlocks.ts";

const read = (source: string, previous: FollowedDocument | null = null) =>
  followBlocks(readMarkdown(source), previous);

function tickAt(document: FollowedDocument, index: number, done: boolean) {
  const list = tasksIn(document);
  const task = list.tasks[index];
  assert(task);
  const tick = tickOf(list, task.item, done);
  assert(tick);

  return tick;
}

const keysOf = ({ document, keys }: FollowedDocument) =>
  document.blocks.map((block) => keys.get(block));

const changedText = ({ keys, changed }: FollowedDocument) =>
  Array.from(keys).flatMap(([block, key]) =>
    changed.has(key) && "_tag" in block ? [JSON.stringify(block)] : [],
  );

test("a task ticked here isn't marked as a change when the saved tick arrives", () => {
  const source = "- [ ] Test the soil\n- [ ] Order the trees\n  - [ ] Pears";
  const before = read(source);
  const ticked = withTicks(before, [tickAt(before, 2, true)]);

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
  const shown = withTicks(before, [tickAt(before, 0, true), tickAt(before, 0, false)]);

  assert.deepEqual(shown.document, before.document);
});
