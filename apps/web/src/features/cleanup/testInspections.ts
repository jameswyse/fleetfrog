import { checkout, featureCheckout, machine } from "../actions/testActionTargets.ts";

import type { Inspection, WorktreeInspection } from "@fleetfrog/protocol/domain/trash";

export const clean: Inspection = {
  fingerprint: "checkout-fp",
  sizeBytes: 1024,
  remote: { _tag: "Fetched" },
  unpushedBranches: [],
  unpushedCommits: 0,
  unpushedTags: 0,
  operation: null,
  submodules: 0,
  stashes: 0,
  changedFiles: 0,
  untrackedFiles: 0,
  ignored: { total: 0, items: [] },
  caches: [{ path: "build", sizeBytes: 512 }],
  linkedWorktrees: 0,
  brokenWorktrees: 0,
  deletionProblem: null,
};

export const worktree = {
  mainPath: checkout.path,
  path: featureCheckout.path,
  branch: "feature",
  sha: "feature-sha",
};

export const inspected: WorktreeInspection = {
  fingerprint: "tree-fp",
  path: worktree.path,
  branch: worktree.branch,
  sha: worktree.sha,
  locked: null,
  missing: null,
  changedFiles: 0,
  untrackedFiles: 0,
  unreachableCommits: 0,
  nestedRepository: null,
  ignored: { total: 0, items: [] },
  caches: [],
};

export const removal = {
  machineId: machine.id,
  request: {
    _tag: "RemoveWorktree",
    path: checkout.path,
    worktree: worktree.path,
    fingerprint: "tree-fp",
    discardChanges: false,
    deleteBranch: null,
  },
} as const;
