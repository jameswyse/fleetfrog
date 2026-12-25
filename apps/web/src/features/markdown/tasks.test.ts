import { assert, test } from "ubqtest";

import { readMarkdown } from "./readMarkdown.ts";
import { tasksIn, tickTasks } from "./tasks.ts";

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

const emoji = { seedling: "🌱" };
const outlineOf = (text: string) => tasksIn(readMarkdown(text, emoji)).outline;

const tickIn = (
  text: string,
  {
    index,
    words,
    done = true,
    seen = text,
  }: {
    readonly index: number;
    readonly words: string;
    readonly done?: boolean;
    readonly seen?: string;
  },
) => tickTasks(text, [{ index, words, done, outline: outlineOf(seen) }], emoji);

test("ticking a task changes only its own mark, wherever the task is written", () => {
  const tick = (index: number, words: string, done = true) =>
    tickIn(source, { index, words, done }).text;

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

test("every task that shows a checkbox can be ticked, however its mark is written", () => {
  const unusual = "\uFEFF- [ ] Prime\n- [\t] Lift\n-\n  [ ] Drain [ ] twice\n- [ ] `[ ] kept`\n";
  const { tasks } = tasksIn(readMarkdown(unusual));
  assert.equal(tasks.length, 4);

  const outline = outlineOf(unusual);
  const all = tasks.map(({ words }, index) => ({ index, words, outline, done: true }));
  const { text, lost } = tickTasks(unusual, all, {});

  assert.equal(text, "\uFEFF- [x] Prime\n- [x] Lift\n-\n  [x] Drain [ ] twice\n- [x] `[ ] kept`\n");
  assert.deepEqual(lost, []);
});

test("a task that moved is found by its words, unless they no longer say which one it is", () => {
  const seen = "- [ ] Pears\n- [ ] Apples\n";
  const moved = "- [ ] New\r\n- [ ] Pears\r\n- [ ] Apples\r\n- [ ] Apples\r\n";

  assert.equal(
    tickIn(moved, { index: 0, words: "Pears", seen }).text,
    moved.replace("- [ ] Pears", "- [x] Pears"),
  );

  const unclear = tickIn(moved, { index: 1, words: "Apples", seen });
  assert.equal(unclear.text, moved);
  assert.equal(unclear.lost.length, 1);
  assert.equal(tickIn(moved, { index: 1, words: "Plums", seen }).lost.length, 1);
});

test("a tick never lands on another task that uses the same words", () => {
  const seen = "# Monday\n\n- [ ] Water\n\n# Tuesday\n\n- [ ] Water\n";
  const moved = "# Sunday\n\n- [ ] Water\n\n# Monday\n\n- [ ] Water\n";
  const { text, lost } = tickIn(moved, { index: 0, words: "Water", seen });

  assert.equal(text, moved);
  assert.equal(lost.length, 1);
});

test("ticking a task that already has that mark leaves the text alone", () => {
  assert.equal(tickIn(source, { index: 0, words: "Test the soil" }).text, source);
});
