import { Schema } from "effect";

import { RepositoryKey } from "./repositoryIdentity.ts";

export const BranchKey = Schema.String.check(
  Schema.isPattern(/^(?:(?:remote|root):.+)?:[^:]+$/u, {
    expected: "a repository key, a colon and a branch, such as remote:github.com/acme/shop:main",
  }),
).pipe(Schema.brand("BranchKey"));
export type BranchKey = typeof BranchKey.Type;

export function branchOf(key: BranchKey) {
  const end = key.lastIndexOf(":");

  return {
    repository: end === 0 ? null : RepositoryKey.make(key.slice(0, end)),
    branch: key.slice(end + 1),
  };
}
