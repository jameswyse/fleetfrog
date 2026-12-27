import { Hash, Predicate, Schema } from "effect";

import { readMarkdown } from "./readMarkdown.ts";
import { plainText } from "./walkMarkdown.ts";

import type { Markdown } from "effect/ui/html";

import type { EmojiCodes, RichDocument } from "./readMarkdown.ts";

export const Tick = Schema.Struct({
  index: Schema.Int,
  words: Schema.String,
  unique: Schema.Boolean,
  unmarked: Schema.Int,
  done: Schema.Boolean,
});
export type Tick = typeof Tick.Type;

interface Task {
  readonly item: Markdown.ListItem;
  readonly words: string;
  readonly done: boolean;
}

export interface TaskList {
  readonly document: Markdown.Document;
  readonly tasks: ReadonlyArray<Task>;
  readonly listed: ReadonlyArray<string>;
}

export const wordsIn = (item: Markdown.ListItem) =>
  item.blocks
    .flatMap((block) =>
      block._tag === "Paragraph" || block._tag === "Heading" ? [plainText(block.content)] : [],
    )
    .join(" ");

export function tasksIn({ document }: Pick<RichDocument, "document">): TaskList {
  const tasks: Array<Task> = [];
  const listed: Array<string> = [];

  const read = (blocks: ReadonlyArray<Markdown.Block>) => {
    for (const block of blocks) {
      if (block._tag === "List") {
        for (const item of block.items) {
          const words = wordsIn(item);
          listed.push(words);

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

  return { document, tasks, listed };
}

const unmarked = ({ document }: TaskList) =>
  Hash.string(
    JSON.stringify(document, (key, value: unknown) =>
      key === "checked" && Predicate.hasProperty(value, "_tag") ? value._tag : value,
    ),
  );

const isListedOnce = ({ listed }: TaskList, words: string) =>
  listed.filter((other) => other === words).length === 1;

export function tickOf(list: TaskList, item: Markdown.ListItem, done: boolean) {
  const index = list.tasks.findIndex((task) => task.item === item);
  const words = list.tasks[index]?.words;

  return words === undefined
    ? undefined
    : { index, words, unique: isListedOnce(list, words), unmarked: unmarked(list), done };
}

export type TaskMatching = "document" | "words";

export function resolveTicks(
  list: TaskList,
  ticks: ReadonlyArray<Tick>,
  matching: TaskMatching = "words",
) {
  const wanted = new Map<number, boolean>();
  const lost: Array<Tick> = [];
  const current = ticks.length === 0 ? undefined : unmarked(list);

  for (const tick of ticks) {
    const index =
      tick.unmarked === current
        ? tick.index
        : matching === "words" && tick.unique && isListedOnce(list, tick.words)
          ? list.tasks.findIndex(({ words }) => words === tick.words)
          : -1;

    if (index === -1) {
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

export function tickTasks(
  source: string,
  ticks: ReadonlyArray<Tick>,
  emoji: EmojiCodes,
  matching: TaskMatching = "words",
) {
  const before = tasksIn(readMarkdown(source, emoji));
  const { wanted, lost } = resolveTicks(before, ticks, matching);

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
    unmarked(after) === unmarked(before) &&
    after.tasks.every(
      ({ done }, index) => done === (wanted.get(index) ?? before.tasks[index]?.done),
    );

  return onlyTheseChanged ? { text, lost } : { text: source, lost: ticks };
}
