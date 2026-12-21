import { Schema } from "effect";

const Branch = Schema.Trimmed.check(Schema.isNonEmpty());

export const CleanupChange = Schema.Struct({ branch: Branch, ignored: Schema.Boolean });
export type CleanupChange = typeof CleanupChange.Type;

export function updateIgnoredBranches(
  branches: readonly string[],
  { branch, ignored }: CleanupChange,
) {
  if (branches.includes(branch) === ignored) {
    return branches;
  }

  return ignored ? [...branches, branch] : branches.filter((name) => name !== branch);
}

export const CleanupSettings = Schema.Struct({
  ignoredBranches: Schema.Array(Branch).check(Schema.isUnique()),
});
export type CleanupSettings = typeof CleanupSettings.Type;

export const defaultCleanupSettings: CleanupSettings = {
  ignoredBranches: ["master", "main", "develop", "dev", "staging", "uat", "pre-prod", "prod"],
};
