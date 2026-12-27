import { Schema } from "effect";

import { Count } from "./count.ts";
import { ReportedList, ReportedText } from "./reported.ts";
import { RepositoryIdentity } from "./repositoryIdentity.ts";

export const FileState = Schema.Literals([".", "M", "T", "A", "D", "R", "C", "U"]);
export type FileState = typeof FileState.Type;

export const ChangedFile = Schema.Struct({
  path: ReportedText,
  originalPath: Schema.NullOr(ReportedText),
  staged: FileState,
  unstaged: FileState,
});
export type ChangedFile = typeof ChangedFile.Type;

function Capped<S extends Schema.Top>(item: S) {
  return Schema.Struct({ items: ReportedList(item), total: Count });
}

export const Upstream = Schema.Struct({
  name: ReportedText,
  ahead: Count,
  behind: Count,
  gone: Schema.Boolean,
});
export type Upstream = typeof Upstream.Type;

export const Head = Schema.TaggedUnion({
  Branch: { name: ReportedText, upstream: Schema.NullOr(Upstream) },
  Detached: { unpushedCommits: Schema.optionalKey(Count) },
  Unborn: { name: ReportedText },
});
export type Head = typeof Head.Type;

export const Commit = Schema.Struct({
  sha: ReportedText,
  subject: ReportedText,
  committedAt: Schema.DateTimeUtc,
});
export type Commit = typeof Commit.Type;

export const BranchTip = Schema.Struct({
  sha: ReportedText,
  subject: ReportedText,
  committedAt: Schema.DateTimeUtc,
  merged: Schema.Boolean,
  pushed: Schema.Boolean,
  localCommits: Count,
});
export type BranchTip = typeof BranchTip.Type;

export const LocalBranch = Schema.Struct({
  name: ReportedText,
  upstream: Schema.NullOr(Upstream),
  tip: Schema.NullOr(BranchTip),
});
export type LocalBranch = typeof LocalBranch.Type;

export const Stash = Schema.Struct({
  index: Count,
  message: ReportedText,
  sha: Schema.NullOr(ReportedText),
  createdAt: Schema.optionalKey(Schema.DateTimeUtc),
});
export type Stash = typeof Stash.Type;

export const Operation = Schema.Literals(["merge", "rebase", "cherry-pick", "revert", "bisect"]);
export type Operation = typeof Operation.Type;

export const DeletedBranch = Schema.Struct({
  name: ReportedText,
  ref: ReportedText,
  sha: ReportedText,
  subject: ReportedText,
  deletedAt: Schema.DateTimeUtc,
});
export type DeletedBranch = typeof DeletedBranch.Type;

export const DroppedStash = Schema.Struct({
  ref: ReportedText,
  sha: ReportedText,
  message: ReportedText,
  droppedAt: Schema.DateTimeUtc,
});
export type DroppedStash = typeof DroppedStash.Type;

export const LinkedWorktree = Schema.Struct({
  path: ReportedText,
  branch: Schema.NullOr(ReportedText),
  state: Schema.Literals(["Present", "Missing", "Broken"]),
});
export type LinkedWorktree = typeof LinkedWorktree.Type;

export const GitStatus = Schema.Struct({
  head: Head,
  operation: Schema.NullOr(Operation),
  lastCommit: Schema.NullOr(Commit),
  changed: Capped(ChangedFile),
  untracked: Capped(ReportedText),
  stashes: Capped(Stash),
  branches: Capped(LocalBranch),
  defaultBranch: Schema.NullOr(ReportedText),
  deletedBranches: Capped(DeletedBranch),
  droppedStashes: Capped(DroppedStash),
  worktrees: ReportedList(LinkedWorktree),
  lastFetchedAt: Schema.NullOr(Schema.DateTimeUtc),
  lastEditedAt: Schema.optionalKey(Schema.DateTimeUtc),
});
export type GitStatus = typeof GitStatus.Type;

const conflicts = new Set(["AA", "AU", "DD", "DU", "UA", "UD", "UU"]);

export function conflictedFiles({ changed }: Pick<GitStatus, "changed">) {
  return changed.items.filter(({ staged, unstaged }) => conflicts.has(staged + unstaged)).length;
}

export const MergedPullRequest = Schema.Struct({
  number: Count,
  url: ReportedText,
  branch: ReportedText,
  sha: ReportedText,
});
export type MergedPullRequest = typeof MergedPullRequest.Type;

export const PullRequest = Schema.Struct({
  number: Count,
  title: ReportedText,
  url: ReportedText,
  branch: ReportedText,
  draft: Schema.Boolean,
});
export type PullRequest = typeof PullRequest.Type;

export const GithubState = Schema.Struct({
  defaultBranch: ReportedText,
  remoteSha: ReportedText,
  trackingSha: Schema.NullOr(ReportedText),
  pullRequests: ReportedList(PullRequest),
  unmatchedPullRequests: Schema.optionalKey(ReportedList(PullRequest)),
  mergedPullRequests: ReportedList(MergedPullRequest),
  checkedAt: Schema.DateTimeUtc,
});
export type GithubState = typeof GithubState.Type;

export const CheckoutStatus = Schema.TaggedUnion({
  Read: { git: GitStatus },
  Failed: { message: ReportedText },
});
export type CheckoutStatus = typeof CheckoutStatus.Type;

export const Worktree = Schema.TaggedUnion({
  Main: {},
  Linked: { mainPath: ReportedText },
});
export type Worktree = typeof Worktree.Type;

export const Placement = Schema.TaggedUnion({
  Repositories: {},
  Archive: {
    originalPath: Schema.NullOr(ReportedText),
    archivedAt: Schema.NullOr(Schema.DateTimeUtc),
  },
});
export type Placement = typeof Placement.Type;

export const ReportedCheckout = Schema.Struct({
  path: ReportedText,
  identity: RepositoryIdentity,
  originUrl: Schema.NullOr(ReportedText),
  directoryName: ReportedText,
  worktree: Worktree,
  placement: Placement,
  status: CheckoutStatus,
  github: Schema.NullOr(GithubState),
  scannedAt: Schema.DateTimeUtc,
});

export const Checkout = Schema.Struct({
  ...ReportedCheckout.fields,
  githubTransferred: Schema.optionalKey(Schema.Literal(true)),
  unavailable: Schema.optionalKey(Schema.Literal(true)),
});
export type Checkout = typeof Checkout.Type;

export function clonePath(checkout: Pick<Checkout, "path" | "worktree">): string {
  return checkout.worktree._tag === "Main" ? checkout.path : checkout.worktree.mainPath;
}
