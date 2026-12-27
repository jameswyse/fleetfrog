import { clonePath, conflictedFiles } from "./checkout.ts";
import { mergeProof } from "./checkoutSummary.ts";

import type { Checkout, GitStatus, LinkedWorktree, LocalBranch, Operation } from "./checkout.ts";
import type { MergeProof } from "./checkoutSummary.ts";
import type { MachineCheckout } from "./fleet.ts";

type WorkingTreeLifecycle =
  | { readonly _tag: "Active" }
  | { readonly _tag: "Finished"; readonly pullRequest: number | null }
  | { readonly _tag: "RemoteGone" };

export type WorkingTreeProblem =
  | { readonly _tag: "Unreadable"; readonly message: string }
  | { readonly _tag: "Conflicts"; readonly files: number }
  | { readonly _tag: "Operation"; readonly operation: Operation };

export interface WorkingTree {
  readonly kind: "Main" | "Linked";
  readonly path: string;
  readonly entry: MachineCheckout | null;
  readonly git: GitStatus | null;
  readonly branch: string | null;
  readonly presence: LinkedWorktree["state"];
  readonly merge: MergeProof | null;
  readonly problem: WorkingTreeProblem | null;
  readonly lifecycle: WorkingTreeLifecycle;
  readonly lastActive: number;
}

export interface CloneOutline {
  readonly path: string;
  readonly main: WorkingTree | null;
  readonly linked: ReadonlyArray<WorkingTree>;
  readonly anchor: { readonly checkout: Checkout; readonly git: GitStatus } | null;
  readonly stashes: GitStatus["stashes"];
  readonly parked: ReadonlyArray<LocalBranch>;
  readonly unreportedBranches: number;
}

const active: WorkingTreeLifecycle = { _tag: "Active" };

function gitOf(checkout: Checkout) {
  return checkout.status._tag === "Read" ? checkout.status.git : null;
}

function problemOf(checkout: Checkout) {
  if (checkout.status._tag === "Failed") {
    return {
      _tag: "Unreadable",
      message: checkout.status.message,
    } satisfies WorkingTreeProblem | null;
  }

  const { git } = checkout.status;
  const files = conflictedFiles(git);

  if (files > 0) {
    return { _tag: "Conflicts", files } satisfies WorkingTreeProblem | null;
  }

  return (
    git.operation === null ? null : { _tag: "Operation", operation: git.operation }
  ) satisfies WorkingTreeProblem | null;
}

function lifecycleOf(options: {
  readonly checkout: Checkout;
  readonly merge: MergeProof | null;
  readonly ignoredBranches: ReadonlyArray<string>;
}) {
  const { checkout, merge } = options;
  const git = gitOf(checkout);

  if (checkout.unavailable || git === null || git.head._tag !== "Branch") {
    return active;
  }

  const { name, upstream } = git.head;
  const defaultBranch = git.defaultBranch ?? checkout.github?.defaultBranch ?? null;

  const settled =
    name !== defaultBranch &&
    !options.ignoredBranches.includes(name) &&
    git.changed.total + git.untracked.total === 0 &&
    git.operation === null;

  if (!settled) {
    return active;
  }

  if (merge !== null) {
    return {
      _tag: "Finished",
      pullRequest: merge._tag === "PullRequest" ? merge.pullRequest.number : null,
    } satisfies WorkingTreeLifecycle;
  }

  return (upstream?.gone === true ? { _tag: "RemoteGone" } : active) satisfies WorkingTreeLifecycle;
}

function lastActiveAt(checkout: Checkout) {
  return gitOf(checkout)?.lastCommit?.committedAt.epochMilliseconds ?? 0;
}

function listedTree(options: {
  readonly entry: MachineCheckout;
  readonly presence: LinkedWorktree["state"];
  readonly ignoredBranches: ReadonlyArray<string>;
}) {
  const { checkout } = options.entry;
  const git = gitOf(checkout);
  const merge = mergeProof(checkout);
  const kind = checkout.worktree._tag;

  return {
    kind,
    path: checkout.path,
    entry: options.entry,
    git,
    branch: git === null || git.head._tag === "Detached" ? null : git.head.name,
    presence: options.presence,
    merge,
    problem: problemOf(checkout),
    lifecycle:
      kind === "Linked"
        ? lifecycleOf({
            checkout,
            merge,
            ignoredBranches: options.ignoredBranches,
          })
        : active,
    lastActive: lastActiveAt(checkout),
  };
}

export function parkedBranches(
  trees: ReadonlyArray<WorkingTree>,
  branches: ReadonlyArray<LocalBranch>,
) {
  const checkedOut = new Set(trees.map(({ branch }) => branch));

  return branches.filter(({ name }) => !checkedOut.has(name));
}

function outlineClone(options: {
  readonly path: string;
  readonly entries: ReadonlyArray<MachineCheckout>;
  readonly ignoredBranches: ReadonlyArray<string>;
}) {
  const { ignoredBranches } = options;
  const mainEntry = options.entries.find(({ checkout }) => checkout.worktree._tag === "Main");
  const reported = mainEntry === undefined ? [] : (gitOf(mainEntry.checkout)?.worktrees ?? []);

  const linkedEntries = options.entries.filter(
    ({ checkout }) => checkout.worktree._tag === "Linked",
  );

  const listed = linkedEntries.map((entry) =>
    listedTree({
      entry,
      presence: reported.find(({ path }) => path === entry.checkout.path)?.state ?? "Present",
      ignoredBranches,
    }),
  );

  const unlisted = reported
    .filter(({ path }) => !linkedEntries.some(({ checkout }) => checkout.path === path))
    .map(
      (worktree) =>
        ({
          kind: "Linked",
          path: worktree.path,
          entry: null,
          git: null,
          branch: worktree.branch,
          presence: worktree.state,
          merge: null,
          problem: null,
          lifecycle: active,
          lastActive: 0,
        }) satisfies WorkingTree,
    );

  const main =
    mainEntry === undefined
      ? null
      : listedTree({ entry: mainEntry, presence: "Present", ignoredBranches });

  const linked = [...listed, ...unlisted].toSorted(
    (left, right) => right.lastActive - left.lastActive,
  );

  const trees = main === null ? linked : [main, ...linked];

  const anchors = trees.flatMap(({ entry, git }) =>
    entry === null || git === null ? [] : [{ checkout: entry.checkout, git }],
  );

  const anchor = anchors.find(({ checkout }) => !checkout.unavailable) ?? anchors[0];
  const branches = anchor?.git.branches;

  let latest = anchor;

  for (const candidate of anchors) {
    if (
      latest &&
      (!candidate.checkout.unavailable || latest.checkout.unavailable) &&
      candidate.checkout.scannedAt.epochMilliseconds > latest.checkout.scannedAt.epochMilliseconds
    ) {
      latest = candidate;
    }
  }

  return {
    path: options.path,
    main,
    linked,
    anchor: anchor ?? null,
    stashes: latest?.git.stashes ?? { items: [], total: 0 },
    parked: branches ? parkedBranches(trees, branches.items) : [],
    unreportedBranches: branches === undefined ? 0 : branches.total - branches.items.length,
  };
}

export function outlineCell(options: {
  readonly entries: ReadonlyArray<MachineCheckout>;
  readonly ignoredBranches: ReadonlyArray<string>;
}): ReadonlyArray<CloneOutline> {
  const clones = Map.groupBy(options.entries, ({ checkout }) => clonePath(checkout));

  return Array.from(clones, ([path, entries]) =>
    outlineClone({
      path,
      entries,
      ignoredBranches: options.ignoredBranches,
    }),
  );
}

export function workingTreesOf(clone: CloneOutline): ReadonlyArray<WorkingTree> {
  return clone.main === null ? clone.linked : [clone.main, ...clone.linked];
}
