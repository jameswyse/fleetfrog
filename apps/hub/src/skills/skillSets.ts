import { Effect, Order } from "effect";

import { maximumSetBytes, maximumSetItems } from "@fleetfrog/protocol/skills/skillSet";

import { refuse } from "./skillItem.ts";

import type { DraftChange, SkillFile, SkillItem } from "@fleetfrog/protocol/skills/skillSet";

const byName = Order.mapInput(Order.String, ({ name }: SkillItem) => name);

export function draftedItems(
  published: readonly SkillItem[],
  draft: ReadonlyArray<Pick<DraftChange, "name" | "item">>,
) {
  const items = new Map(published.map((item) => [item.name, item]));

  for (const { name, item } of draft) {
    if (item) {
      items.set(name, item);
    } else {
      items.delete(name);
    }
  }

  return [...items.values()].toSorted(byName);
}

export const checkSetSize = Effect.fnUntraced(function* (
  items: ReadonlyArray<{ readonly files: ReadonlyArray<{ readonly size: number }> }>,
) {
  if (items.length > maximumSetItems) {
    return yield* refuse(`The set can hold up to ${maximumSetItems} skills and instruction files.`);
  }

  const bytes = items.flatMap(({ files }) => files).reduce((total, { size }) => total + size, 0);

  return bytes > maximumSetBytes ? yield* refuse("The whole set can be up to 64 MiB.") : undefined;
});

const sameFile = (a: SkillFile | undefined, b: SkillFile | undefined) =>
  a?.checksum === b?.checksum && a?.executable === b?.executable;

const filesByPath = ({ files }: SkillItem) => new Map(files.map((file) => [file.path, file]));

export function moveEdits(before: SkillItem, edited: SkillItem, after: SkillItem) {
  const was = filesByPath(before);
  const now = filesByPath(edited);
  const next = filesByPath(after);

  for (const path of new Set([...was.keys(), ...now.keys()])) {
    const file = now.get(path);

    if (sameFile(was.get(path), file)) {
      continue;
    }

    if (file) {
      next.set(path, file);
    } else {
      next.delete(path);
    }
  }

  const sourceEdited = JSON.stringify(before.source) !== JSON.stringify(edited.source);

  return {
    name: after.name,
    source: sourceEdited ? edited.source : after.source,
    files: [...next.values()],
  };
}
