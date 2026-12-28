import { maximumReportedItems } from "./reported.ts";

import type { Checkout } from "./checkout.ts";
import type { CheckoutDiskUse, CleanupTarget } from "./diskUse.ts";
import type { RepositoryKey } from "./repositoryIdentity.ts";
import type { InspectionResult } from "./trash.ts";

export function measuredCleanup(
  checkout: Checkout,
  repositoryKey: RepositoryKey,
  use: CheckoutDiskUse | undefined,
  { builds }: { builds: boolean },
) {
  if (checkout.unavailable || checkout.status._tag !== "Read") {
    return "Status unavailable";
  }

  const { git } = checkout.status;

  if (git.operation) {
    return "Git operation in progress";
  }

  if (git.changed.total || git.untracked.total) {
    return "Local edits";
  }

  if (builds && use && !use.incomplete && !use.rebuildableBytes) {
    return "No build files";
  }

  if (!git.lastCommit) {
    return "No commits";
  }

  const target = use?.cleanup;

  if (use?.incomplete) {
    return "Scan incomplete";
  }

  if (!target || (checkout.worktree._tag === "Linked" && !target.buildStamp)) {
    return "Couldn't verify folder";
  }

  if (
    target.repositoryKey !== repositoryKey ||
    target.commit !== git.lastCommit.sha ||
    target.branch !== (git.head._tag === "Branch" ? git.head.name : null)
  ) {
    return "Changed since scan";
  }

  if (builds && !use.rebuildableFolders?.length) {
    return "Scan incomplete";
  }

  const folders = builds ? (use.rebuildableFolders ?? []) : [];

  if (folders.length > maximumReportedItems) {
    return "Over 5,000 build folders";
  }

  return { target, folders, use };
}

export function inspectionProblem(
  path: string,
  main: string,
  target: CleanupTarget,
  result: Exclude<InspectionResult, { _tag: "Failed" }>,
) {
  const { changedFiles, untrackedFiles } = result.inspection;

  if (changedFiles || untrackedFiles) {
    return "Local edits or untracked files";
  }

  if (result._tag === "WorktreeInspected") {
    const tree = result.inspection;

    if (
      path === main ||
      tree.path !== path ||
      tree.branch !== target.branch ||
      tree.sha !== target.commit ||
      tree.missing
    ) {
      return "Worktree changed";
    }
  } else if (path !== main) {
    return "Folder changed";
  }

  return null;
}
