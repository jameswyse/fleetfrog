import { assert, test } from "ubqtest";

import { tickTask } from "./tasks.ts";

const noEmoji = {};

const source = `# Planting

\`\`\`md
- [ ] Test the soil
\`\`\`

- [x] Test the soil
- [ ] Order the trees
  1. [ ] Apples
  2. [ ] Pears

<details><summary>Later</summary>

- [ ] Order the trees

</details>

> - [ ] Water :seedling:
`;

test("ticking a task changes only its own mark, wherever the task is written", () => {
  const tick = (index: number, words: string, done = true) =>
    tickTask(source, { index, words, done }, { seedling: "🌱" });

  assert.equal(
    tick(0, "Test the soil", false),
    source.replace("- [x] Test the soil", "- [ ] Test the soil"),
  );
  assert.equal(tick(3, "Pears"), source.replace("2. [ ] Pears", "2. [x] Pears"));
  assert.equal(
    tick(4, "Order the trees"),
    source.replace("</summary>\n\n- [ ]", "</summary>\n\n- [x]"),
  );
  assert.equal(tick(5, "Water 🌱"), source.replace("> - [ ]", "> - [x]"));
});

test("a task that moved is found by its words, unless they no longer say which one it is", () => {
  const moved = "- [ ] New\r\n- [ ] Pears\r\n- [ ] Apples\r\n- [ ] Apples\r\n";

  assert.equal(
    tickTask(moved, { index: 0, words: "Pears", done: true }, noEmoji),
    moved.replace("- [ ] Pears", "- [x] Pears"),
  );
  assert.equal(tickTask(moved, { index: 0, words: "Apples", done: true }, noEmoji), null);
  assert.equal(tickTask(moved, { index: 1, words: "Plums", done: true }, noEmoji), null);
});

test("ticking a task that already has that mark leaves the text alone", () => {
  assert.equal(tickTask(source, { index: 0, words: "Test the soil", done: true }, noEmoji), source);
});
