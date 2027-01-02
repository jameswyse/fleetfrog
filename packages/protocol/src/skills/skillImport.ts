import { Schema } from "effect";

import { Count } from "../domain/count.ts";
import { GithubPath } from "../domain/github.ts";
import { ItemName, maximumSetItems } from "./skillSet.ts";

export const GitRef = Schema.String.check(
  Schema.isMaxLength(255),
  Schema.isPattern(/^[^\s\p{Cc}~^:?*[\\]+$/u, { expected: "a branch, tag or commit" }),
);

export const GitCommit = Schema.String.check(Schema.isPattern(/^[0-9a-f]{40}$/u));

export const FindRepositorySkills = Schema.Struct({
  repository: GithubPath,
  ref: Schema.optionalKey(GitRef),
});
export type FindRepositorySkills = typeof FindRepositorySkills.Type;

export const FoundSkill = Schema.Struct({
  path: Schema.String,
  name: Schema.String,
  description: Schema.NullOr(Schema.String),
  files: Count,
  size: Count,
  problem: Schema.NullOr(Schema.String),
});
export type FoundSkill = typeof FoundSkill.Type;

const snapshot = { repository: GithubPath, ref: GitRef, commit: GitCommit };

export const RepositorySkills = Schema.Struct({ ...snapshot, skills: Schema.Array(FoundSkill) });
export type RepositorySkills = typeof RepositorySkills.Type;

export const ImportSkills = Schema.Struct({
  ...snapshot,
  paths: Schema.NonEmptyArray(Schema.String).check(
    Schema.isMaxLength(maximumSetItems),
    Schema.makeFilter((paths) => new Set(paths).size === paths.length, {
      expected: "each folder once",
    }),
  ),
});
export type ImportSkills = typeof ImportSkills.Type;

export const ImportReceipt = Schema.Struct({ imported: Schema.Array(ItemName) });
