import { assert, test } from "ubqtest";

import { readMarkdown } from "./readMarkdown.ts";
import { tasksIn, tickOf, tickTasks } from "./tasks.ts";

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

const tickIn = (
  text: string,
  {
    index,
    done = true,
    seen = text,
  }: {
    readonly index: number;
    readonly done?: boolean;
    readonly seen?: string;
  },
) => {
  const list = tasksIn(readMarkdown(seen, emoji));
  const task = list.tasks[index];
  assert(task);
  const tick = tickOf(list, task.item, done);
  assert(tick);

  return tickTasks(text, [tick], emoji);
};

test("ticking a task changes only its own mark, wherever the task is written", () => {
  const tick = (index: number, done = true) => tickIn(source, { index, done }).text;

  assert.equal(tick(0, false), source.replace("- [x] Test the soil", "- [ ] Test the soil"));
  assert.equal(tick(3), source.replace("2. [ ] Pears", "2. [x] Pears"));
  assert.equal(tick(4), source.replace("</summary>\n\n- [ ]", "</summary>\n\n- [x]"));
  assert.equal(tick(5), source.replace("> - [ ]", "> - [x]"));
});

test("every task that shows a checkbox can be ticked, however its mark is written", () => {
  const unusual = "\uFEFF- [ ] Prime\n- [\t] Lift\n-\n  [ ] Drain [ ] twice\n- [ ] `[ ] kept`\n";
  const list = tasksIn(readMarkdown(unusual));
  assert.equal(list.tasks.length, 4);

  const all = list.tasks.flatMap(({ item }) => tickOf(list, item, true) ?? []);
  const { text, lost } = tickTasks(unusual, all, {});

  assert.equal(text, "\uFEFF- [x] Prime\n- [x] Lift\n-\n  [x] Drain [ ] twice\n- [x] `[ ] kept`\n");
  assert.deepEqual(lost, []);
});

test("a task that moved is found by its words, unless they no longer say which one it is", () => {
  const seen = "- [ ] Pears\n- [ ] Apples\n";
  const moved = "- [ ] New\r\n- [ ] Pears\r\n- [ ] Apples\r\n- [ ] Apples\r\n";

  assert.equal(tickIn(moved, { index: 0, seen }).text, moved.replace("- [ ] Pears", "- [x] Pears"));

  const unclear = tickIn(moved, { index: 1, seen });
  assert.equal(unclear.text, moved);
  assert.equal(unclear.lost.length, 1);
  assert.equal(tickIn("- [ ] Pears\n", { index: 1, seen }).lost.length, 1);
});

test("a tick never lands on another task that uses the same words", () => {
  const day = (name: string) => `# ${name}\n\n- [ ] Water\n\n`;

  const folded = (name: string) =>
    `<details><summary>${name}</summary>\n\n- [ ] Water\n\n</details>\n\n`;

  const nested = (name: string) => `- ${name}\n  - [ ] Water\n`;

  for (const [seen, now] of [
    [day("Monday") + day("Tuesday"), day("Sunday") + day("Monday")],
    [day("Monday") + day("Tuesday"), day("Tuesday")],
    [nested("Monday") + nested("Tuesday"), nested("Tuesday") + nested("Monday")],
    [folded("Monday") + folded("Tuesday"), folded("Tuesday") + folded("Monday")],
    ["- [ ] Water\n- Water\n", "- Water\n- [ ] Water\n"],
    ["- [ ] Prime\n- Drain\n", "- Prime\n- [ ] Drain\n"],
    ["- [ ] Prime\n\nUse `[ ] box`.\n", "- Prime\n\nUse `[ ] box`.\n"],
  ] as const) {
    const { text, lost } = tickIn(now, { index: 0, seen });

    assert.equal(text, now);
    assert.equal(lost.length, 1);
  }
});

test("a tick finds its task when another item gains a checkbox", () => {
  const now = "- [ ] Prep\n- [ ] Check\n";

  assert.equal(
    tickIn(now, { index: 0, seen: "- Prep\n- [ ] Check\n" }).text,
    "- [ ] Prep\n- [x] Check\n",
  );
});

test("ticking a task that already has that mark leaves the text alone", () => {
  assert.equal(tickIn(source, { index: 0 }).text, source);
});
