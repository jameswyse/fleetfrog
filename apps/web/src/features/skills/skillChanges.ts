import { Schema } from "effect";

import { ItemName, SkillFile, SkillItem } from "@fleetfrog/protocol/skills/skillSet";

import { mainFileOf } from "./listedSkills.ts";

import type { SkillSet } from "@fleetfrog/protocol/skills/skillSet";

export const FileChange = Schema.Struct({
  path: SkillFile.fields.path,
  before: Schema.NullOr(SkillFile),
  after: Schema.NullOr(SkillFile),
});
export type FileChange = typeof FileChange.Type;

export const ItemChange = Schema.Struct({
  name: ItemName,
  before: Schema.NullOr(SkillItem),
  after: Schema.NullOr(SkillItem),
  files: Schema.Array(FileChange),
});
export type ItemChange = typeof ItemChange.Type;

const isSameFile = (before: SkillFile | null, after: SkillFile | null) =>
  before?.checksum === after?.checksum && before?.executable === after?.executable;

export const runs = ({ before, after }: FileChange) =>
  (after?.executable ?? false) || (before?.executable ?? false);

const programs =
  /\.(?:sh|bash|zsh|fish|ps1|bat|cmd|py|rb|pl|js|mjs|cjs|ts|php|lua|exe|dll|so|dylib|bin|jar|wasm|appimage|zip|tar|gz|tgz|bz2|xz|7z|rar)$/iu;

export const needsCare = (change: FileChange) => runs(change) || programs.test(change.path);

export const hasNewContents = ({ before, after }: FileChange) =>
  before?.checksum !== after?.checksum;

export function compareItem(
  name: ItemName,
  before: SkillItem | null,
  after: SkillItem | null,
): ItemChange {
  const earlier = new Map(before?.files.map((file) => [file.path, file]));
  const later = new Map(after?.files.map((file) => [file.path, file]));
  const main = mainFileOf(name);

  const files = [...new Set([...earlier.keys(), ...later.keys()])]
    .flatMap((path) => {
      const file = { path, before: earlier.get(path) ?? null, after: later.get(path) ?? null };

      return isSameFile(file.before, file.after) ? [] : [file];
    })
    .toSorted(
      (a, b) =>
        Number(runs(b)) - Number(runs(a)) ||
        Number(needsCare(b)) - Number(needsCare(a)) ||
        Number(b.path === main) - Number(a.path === main) ||
        a.path.localeCompare(b.path),
    );

  return { name, before, after, files };
}

export const draftChanges = ({ published, draft }: SkillSet): readonly ItemChange[] =>
  draft.map(({ name, item }) =>
    compareItem(name, published?.items.find((each) => each.name === name) ?? null, item),
  );

export const clientEditorOf = ({ draft }: SkillSet, name: ItemName) =>
  draft.find((each) => each.name === name)?.editedBy ?? null;

export function changesBetween(
  before: readonly SkillItem[],
  after: readonly SkillItem[],
): readonly ItemChange[] {
  const earlier = new Map(before.map((item) => [item.name, item]));
  const later = new Map(after.map((item) => [item.name, item]));

  return [...new Set([...earlier.keys(), ...later.keys()])]
    .toSorted((a, b) => a.localeCompare(b))
    .flatMap((name) => {
      const change = compareItem(name, earlier.get(name) ?? null, later.get(name) ?? null);

      return change.before?.checksum === change.after?.checksum ? [] : [change];
    });
}

export const changeKind = ({ before, after }: ItemChange) =>
  before === null ? "added" : after === null ? "removed" : "edited";

export const changeLabels = { added: "New", removed: "Removed", edited: "Edited" } as const;
