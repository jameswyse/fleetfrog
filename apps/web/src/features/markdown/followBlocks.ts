import type { Markdown } from "effect/ui/html";

import type { RichDocument } from "./readMarkdown.ts";

export type Block = Markdown.Block | Markdown.ListItem;
export type KeyedPart = Block | Markdown.Island["attributes"];

export interface FollowedDocument extends RichDocument {
  readonly keys: ReadonlyMap<KeyedPart, number>;
  readonly changed: ReadonlySet<number>;
  readonly nextKey: number;
  readonly revision: number;
}

function childrenOf(block: Block): ReadonlyArray<Block> {
  return block._tag === "List" ? block.items : "blocks" in block ? block.blocks : [];
}

const isSection = (block: Block | undefined) =>
  block?._tag === "Island" && block.name === "Section";

const sameKind = (before: Block, after: Block) =>
  before._tag === after._tag &&
  (before._tag !== "Island" || (after._tag === "Island" && before.name === after.name));

function describer() {
  const described = new Map<Block, string>();

  return (block: Block) => {
    const known = described.get(block);

    if (known !== undefined) {
      return known;
    }

    const description = JSON.stringify(block);
    described.set(block, description);

    return description;
  };
}

function pairSame(
  before: ReadonlyArray<Block>,
  after: ReadonlyArray<Block>,
  describe: (block: Block) => string,
) {
  const same = (left: Block | undefined, right: Block | undefined) =>
    left !== undefined && right !== undefined && describe(left) === describe(right);

  const pairs = new Map<number, number>();
  let start = 0;
  let end = 0;

  while (same(before[start], after[start])) {
    pairs.set(start, start);
    start += 1;
  }

  while (
    end < Math.min(before.length, after.length) - start &&
    same(before[before.length - 1 - end], after[after.length - 1 - end])
  ) {
    end += 1;
    pairs.set(after.length - end, before.length - end);
  }

  const places = new Map<string, Array<number>>();

  for (let index = before.length - end - 1; index >= start; index -= 1) {
    const block = before[index];

    if (block !== undefined) {
      const description = describe(block);
      places.set(description, [...(places.get(description) ?? []), index]);
    }
  }

  for (let index = start; index < after.length - end; index += 1) {
    const block = after[index];
    const place = block && places.get(describe(block))?.pop();

    if (place !== undefined) {
      pairs.set(index, place);
    }
  }

  return pairs;
}

function pairAltered(
  before: ReadonlyArray<Block>,
  after: ReadonlyArray<Block>,
  pairs: Map<number, number>,
  describe: (block: Block) => string,
) {
  const taken = new Set(pairs.values());

  const pair = (index: number, place: number) => {
    pairs.set(index, place);
    taken.add(place);
  };

  const summaryOf = (block: Block) => childrenOf(block).slice(0, 1).map(describe).join("");

  after.forEach((block, index) => {
    if (isSection(block) && !pairs.has(index)) {
      const place = before.findIndex(
        (other, position) =>
          isSection(other) && !taken.has(position) && summaryOf(other) === summaryOf(block),
      );

      if (place !== -1) {
        pair(index, place);
      }
    }
  });

  after.forEach((block, index) => {
    const place = (pairs.get(index - 1) ?? -1) + 1;
    const other = before[place];

    if (!pairs.has(index) && other && !taken.has(place) && sameKind(other, block)) {
      pair(index, place);
    }
  });
}

export function followBlocks(
  rich: RichDocument,
  previous: FollowedDocument | null = null,
): FollowedDocument {
  const keys = new Map<KeyedPart, number>();
  const changed = new Set<number>();
  const describe = describer();
  let nextKey = previous?.nextKey ?? 0;

  const name = (block: Block, key: number) => {
    keys.set(block, key);

    if (block._tag === "Island") {
      keys.set(block.attributes, key);
    }
  };

  const add = (block: Block) => {
    const key = nextKey;
    nextKey += 1;
    name(block, key);
    childrenOf(block).forEach(add);

    return key;
  };

  const keep = (before: Block, after: Block) => {
    const key = previous?.keys.get(before);

    if (key === undefined) {
      return add(after);
    }

    name(after, key);

    return key;
  };

  const keepAll = (before: Block, after: Block) => {
    keep(before, after);
    const children = childrenOf(before);

    childrenOf(after).forEach((child, index) => {
      const other = children[index];

      if (other === undefined) {
        add(child);
      } else {
        keepAll(other, child);
      }
    });
  };

  const follow = (before: ReadonlyArray<Block>, after: ReadonlyArray<Block>) => {
    const pairs = pairSame(before, after, describe);
    const unchanged = new Set(pairs.keys());
    pairAltered(before, after, pairs, describe);
    let marked = 0;

    after.forEach((block, index) => {
      const other = before[pairs.get(index) ?? -1];

      if (other === undefined) {
        changed.add(add(block));
        marked += 1;
      } else if (unchanged.has(index)) {
        keepAll(other, block);
      } else {
        const key = keep(other, block);
        const inside = follow(childrenOf(other), childrenOf(block));

        if (inside === 0) {
          changed.add(key);
        }

        marked += 1;
      }
    });

    return marked;
  };

  if (previous === null) {
    rich.document.blocks.forEach(add);
  } else {
    follow(previous.document.blocks, rich.document.blocks);
  }

  return { ...rich, keys, changed, nextKey, revision: (previous?.revision ?? 0) + 1 };
}
