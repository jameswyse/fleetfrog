import { Schema } from "effect";

import { Checksum } from "../library/libraryFiles.ts";
import { GitCommit } from "./skillImport.ts";
import { ItemName, SkillFilePath, SkillItem, SkillSource } from "./skillSet.ts";

import type { SkillFile } from "./skillSet.ts";

export const SkillSourceCheck = Schema.Struct({
  name: ItemName,
  source: SkillSource,
  checkedAt: Schema.NullOr(Schema.DateTimeUtcFromString),
  failure: Schema.NullOr(Schema.String),
  update: Schema.NullOr(GitCommit),
});
export type SkillSourceCheck = typeof SkillSourceCheck.Type;

export const SkillSources = Schema.Struct({ sources: Schema.Array(SkillSourceCheck) });
export type SkillSources = typeof SkillSources.Type;

export const ReadSkillUpdate = Schema.Struct({ name: ItemName });

export const SkillUpdate = Schema.Struct({
  current: SkillItem,
  base: SkillItem,
  update: SkillItem,
});
export type SkillUpdate = typeof SkillUpdate.Type;

export const UpdateChoice = Schema.Union([
  Schema.Struct({ path: SkillFilePath, take: Schema.Literals(["mine", "theirs"]) }),
  Schema.Struct({ path: SkillFilePath, contents: Schema.Uint8ArrayFromBase64 }),
]);
export type UpdateChoice = typeof UpdateChoice.Type;

export const ApplySkillUpdate = Schema.Struct({
  name: ItemName,
  checksum: Checksum,
  commit: GitCommit,
  choices: Schema.Array(UpdateChoice).check(
    Schema.makeFilter(
      (choices) => new Set(choices.map(({ path }) => path)).size === choices.length,
      {
        expected: "each path once",
      },
    ),
  ),
});
export type ApplySkillUpdate = typeof ApplySkillUpdate.Type;

export const AppliedSkillUpdate = Schema.Struct({ checksum: Checksum });

interface Files {
  readonly files: readonly SkillFile[];
}

export interface UpdateConflict {
  readonly path: string;
  readonly base: SkillFile | null;
  readonly mine: SkillFile | null;
  readonly theirs: SkillFile | null;
  readonly executable: boolean | null;
}

export interface UpdatePlan {
  readonly files: readonly SkillFile[];
  readonly conflicts: readonly UpdateConflict[];
}

const differs = Symbol("differs");

const combine = <A>(base: A | null, mine: A, theirs: A) => {
  if (mine === base) {
    return theirs;
  }

  return theirs === base || theirs === mine ? mine : differs;
};

const byPath = ({ files }: Files) => new Map(files.map((file) => [file.path, file]));

const isSame = (one: SkillFile | null, other: SkillFile | null) =>
  one?.checksum === other?.checksum && one?.executable === other?.executable;

export function hasSameFiles(one: Files, other: Files) {
  const others = byPath(other);

  return (
    one.files.length === other.files.length &&
    one.files.every((file) => isSame(file, others.get(file.path) ?? null))
  );
}

export function planUpdate(base: Files, mine: Files, theirs: Files): UpdatePlan {
  const [was, own, incoming] = [byPath(base), byPath(mine), byPath(theirs)];
  const files: SkillFile[] = [];
  const conflicts: UpdateConflict[] = [];

  for (const path of [...new Set([...was.keys(), ...own.keys(), ...incoming.keys()])].toSorted()) {
    const before = was.get(path) ?? null;
    const kept = own.get(path) ?? null;
    const sent = incoming.get(path) ?? null;

    const settled = isSame(kept, before)
      ? { file: sent }
      : isSame(sent, before) || isSame(sent, kept)
        ? { file: kept }
        : null;

    if (settled) {
      files.push(...(settled.file ? [settled.file] : []));
      continue;
    }

    const conflict = { path, base: before, mine: kept, theirs: sent };

    if (!kept || !sent) {
      conflicts.push({ ...conflict, executable: (kept ?? sent)?.executable ?? false });
      continue;
    }

    const checksum = combine(before?.checksum ?? null, kept.checksum, sent.checksum);
    const executable = combine(before?.executable ?? null, kept.executable, sent.executable);

    if (checksum === differs || executable === differs) {
      conflicts.push({ ...conflict, executable: executable === differs ? null : executable });
      continue;
    }

    files.push({ ...(checksum === kept.checksum ? kept : sent), executable });
  }

  return { files, conflicts };
}
