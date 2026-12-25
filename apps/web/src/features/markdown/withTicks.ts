import { Array as Arr, Option } from "effect";

import { findTask, tasksIn } from "./tasks.ts";

import type { Markdown } from "effect/ui/html";

import type { Block, FollowedDocument } from "./followBlocks.ts";
import type { Tick } from "./tasks.ts";

export function withTicks(
  followed: FollowedDocument,
  ticks: ReadonlyArray<Tick>,
): FollowedDocument {
  const tasks = tasksIn(followed);

  const marks = new Map(
    ticks.flatMap((tick) => {
      const task = tasks[findTask(tasks, tick) ?? -1];

      return task === undefined || task.done === tick.done ? [] : [[task.item, tick.done] as const];
    }),
  );

  if (marks.size === 0) {
    return followed;
  }

  const keys = new Map(followed.keys);

  const rekeyed = <B extends Block>(before: B, after: B) => {
    const key = keys.get(before);

    if (key !== undefined) {
      keys.set(after, key);
    }

    return after;
  };

  function markBlocks(level: ReadonlyArray<Markdown.Block>): ReadonlyArray<Markdown.Block> {
    const markItem = (item: Markdown.ListItem): Markdown.ListItem => {
      const blocks = markBlocks(item.blocks);
      const done = marks.get(item);

      return blocks === item.blocks && done === undefined
        ? item
        : rekeyed(item, {
            ...item,
            blocks,
            checked: done === undefined ? item.checked : Option.some(done),
          });
    };

    const markBlock = (block: Markdown.Block): Markdown.Block => {
      if (block._tag === "List") {
        const items = Arr.map(block.items, markItem);

        return items.every((item, index) => item === block.items[index])
          ? block
          : rekeyed(block, { ...block, items });
      }

      if (block._tag === "Blockquote" || block._tag === "Island") {
        const blocks = markBlocks(block.blocks);

        return blocks === block.blocks ? block : rekeyed(block, { ...block, blocks });
      }

      return block;
    };

    const marked = level.map(markBlock);

    return marked.every((block, index) => block === level[index]) ? level : marked;
  }

  return { ...followed, document: { blocks: markBlocks(followed.document.blocks) }, keys };
}

export function withoutTicked(
  followed: FollowedDocument,
  ticks: ReadonlyArray<Tick>,
): FollowedDocument {
  const tasks = tasksIn(followed);

  const ticked = new Set(
    ticks.map((tick) => {
      const task = tasks[findTask(tasks, tick) ?? -1];

      return task && followed.keys.get(task.item);
    }),
  );

  return {
    ...followed,
    changed: new Set([...followed.changed].filter((key) => !ticked.has(key))),
  };
}
