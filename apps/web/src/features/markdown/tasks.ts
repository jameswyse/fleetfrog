import { Hash, Schema } from "effect";

import { readMarkdown } from "./readMarkdown.ts";
import { plainText } from "./walkMarkdown.ts";

import type { Markdown } from "effect/ui/html";

import type { EmojiCodes, RichDocument } from "./readMarkdown.ts";

export const Tick = Schema.Struct({
  index: Schema.Int,
  words: Schema.String,
  unique: Schema.Boolean,
  outline: Schema.Int,
  done: Schema.Boolean,
});
export type Tick = typeof Tick.Type;

interface Task {
  readonly item: Markdown.ListItem;
  readonly words: string;
  readonly done: boolean;
}

export interface TaskList {
  readonly tasks: ReadonlyArray<Task>;
  readonly outline: number;
}

export const wordsIn = (item: Markdown.ListItem) =>
  item.blocks
    .flatMap((block) =>
      block._tag === "Paragraph" || block._tag === "Heading" ? [plainText(block.content)] : [],
    )
    .join(" ");

export function tasksIn({ document }: Pick<RichDocument, "document">): TaskList {
  const tasks: Array<Task> = [];
  const outline: Array<string> = [];

  const read = (blocks: ReadonlyArray<Markdown.Block>) => {
    for (const block of blocks) {
      if (block._tag === "Heading") {
        outline.push(`# ${plainText(block.content)}`);
      } else if (block._tag === "List") {
        for (const item of block.items) {
          const words = wordsIn(item);
          outline.push(words);

          if (item.checked._tag === "Some") {
            tasks.push({ item, words, done: item.checked.value });
          }

          read(item.blocks);
        }
      } else if ("blocks" in block) {
        read(block.blocks);
      }
    }
  };

  read(document.blocks);

  return { tasks, outline: Hash.string(JSON.stringify(outline)) };
}

function findTask({ tasks, outline }: TaskList, tick: Tick) {
  if (outline === tick.outline) {
    return tick.index;
  }

  const [first, ...others] = tasks.flatMap(({ words }, index) =>
    words === tick.words ? [index] : [],
  );

  return tick.unique && others.length === 0 ? first : undefined;
}

export function tickOf({ tasks, outline }: TaskList, item: Markdown.ListItem, done: boolean) {
  const index = tasks.findIndex((task) => task.item === item);
  const words = tasks[index]?.words;

  if (words === undefined) {
    return undefined;
  }

  const unique = tasks.filter((task) => task.words === words).length === 1;

  return { index, words, unique, outline, done };
}

export function resolveTicks(list: TaskList, ticks: ReadonlyArray<Tick>) {
  const wanted = new Map<number, boolean>();
  const lost: Array<Tick> = [];

  for (const tick of ticks) {
    const index = findTask(list, tick);

    if (index === undefined) {
      lost.push(tick);
    } else {
      wanted.set(index, tick.done);
    }
  }

  return { wanted, lost };
}

const checkbox = /\[[ \txX]\](?=\s)/gu;

function withMarks(
  source: string,
  places: ReadonlyArray<number>,
  isDone: (position: number) => boolean | undefined,
) {
  let marked = "";
  let end = 0;

  places.forEach((place, position) => {
    const done = isDone(position);

    if (done !== undefined) {
      marked += source.slice(end, place) + (done ? "x" : " ");
      end = place + 1;
    }
  });

  return marked + source.slice(end);
}

function markPositions(source: string, places: ReadonlyArray<number>, emoji: EmojiCodes) {
  const positions: Array<number> = [];

  for (let bit = 1; bit < places.length; bit *= 2) {
    const coded = withMarks(source, places, (position) => (position & bit) !== 0);

    tasksIn(readMarkdown(coded, emoji)).tasks.forEach(({ done }, index) => {
      positions[index] = (positions[index] ?? 0) + (done ? bit : 0);
    });
  }

  return positions;
}

export function tickTasks(source: string, ticks: ReadonlyArray<Tick>, emoji: EmojiCodes) {
  const before = tasksIn(readMarkdown(source, emoji));
  const { wanted, lost } = resolveTicks(before, ticks);

  const altered = Array.from(wanted).filter(([index, done]) => before.tasks[index]?.done !== done);

  if (altered.length === 0) {
    return { text: source, lost };
  }

  const places = Array.from(source.matchAll(checkbox), ({ index }) => index + 1);
  const positions = markPositions(source, places, emoji);
  const marks = new Map(altered.map(([index, done]) => [positions[index] ?? 0, done]));
  const text = withMarks(source, places, (position) => marks.get(position));
  const after = tasksIn(readMarkdown(text, emoji));

  const onlyTheseChanged =
    after.outline === before.outline &&
    after.tasks.every(
      ({ done }, index) => done === (wanted.get(index) ?? before.tasks[index]?.done),
    );

  return onlyTheseChanged ? { text, lost } : { text: source, lost: ticks };
}
