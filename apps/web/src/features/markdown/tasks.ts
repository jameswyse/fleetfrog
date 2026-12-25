import { Schema } from "effect";

import { readMarkdown } from "./readMarkdown.ts";
import { plainText } from "./walkMarkdown.ts";

import type { Markdown } from "effect/ui/html";

import type { EmojiCodes, RichDocument } from "./readMarkdown.ts";

export const Tick = Schema.Struct({
  index: Schema.Int,
  words: Schema.String,
  done: Schema.Boolean,
});
export type Tick = typeof Tick.Type;

export interface Task {
  readonly item: Markdown.ListItem;
  readonly words: string;
  readonly done: boolean;
}

export const wordsIn = (item: Markdown.ListItem) =>
  item.blocks
    .flatMap((block) =>
      block._tag === "Paragraph" || block._tag === "Heading" ? [plainText(block.content)] : [],
    )
    .join(" ");

function* tasksUnder(blocks: ReadonlyArray<Markdown.Block>): Generator<Task> {
  for (const block of blocks) {
    if (block._tag === "List") {
      for (const item of block.items) {
        if (item.checked._tag === "Some") {
          yield { item, words: wordsIn(item), done: item.checked.value };
        }

        yield* tasksUnder(item.blocks);
      }
    } else if ("blocks" in block) {
      yield* tasksUnder(block.blocks);
    }
  }
}

export const tasksIn = ({ document }: RichDocument): ReadonlyArray<Task> =>
  Array.from(tasksUnder(document.blocks));

export function findTask(tasks: ReadonlyArray<Task>, { index, words }: Tick) {
  if (tasks[index]?.words === words) {
    return index;
  }

  const [first, ...others] = tasks.flatMap((task, position) =>
    task.words === words ? [position] : [],
  );

  return others.length === 0 ? first : undefined;
}

const checkbox = /^[ \t>]*(?:(?:[-*+]|\d{1,9}[.)])[ \t>]+)+\[[ xX]\](?=\s|$)/gmu;

export function tickTask(source: string, tick: Tick, emoji: EmojiCodes) {
  const tasks = tasksIn(readMarkdown(source, emoji));
  const target = findTask(tasks, tick);

  if (target === undefined) {
    return null;
  }

  if (tasks[target]?.done === tick.done) {
    return source;
  }

  const places = Array.from(
    source.matchAll(checkbox),
    ({ index, 0: found }) => index + found.length - 2,
  );

  const likeliest = [...places.slice(target), ...places.slice(0, target)];

  for (const place of likeliest) {
    const ticked = source.slice(0, place) + (tick.done ? "x" : " ") + source.slice(place + 1);
    const after = tasksIn(readMarkdown(ticked, emoji));

    const onlyTargetChanged =
      after.length === tasks.length &&
      after.every(
        ({ words, done }, index) =>
          words === tasks[index]?.words &&
          done === (index === target ? tick.done : tasks[index].done),
      );

    if (onlyTargetChanged) {
      return ticked;
    }
  }

  return null;
}
