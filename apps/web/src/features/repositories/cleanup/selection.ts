import { Array as Arr, Schema } from "effect";

import { plural } from "#/ui/plural.ts";
import { clonePath } from "@fleetfrog/protocol/domain/checkout";
import { BuildFolder, CleanupTarget } from "@fleetfrog/protocol/domain/diskUse";
import { machineLabel } from "@fleetfrog/protocol/domain/fleet";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { maximumReportedItems } from "@fleetfrog/protocol/domain/reported";

import { machineBlocker } from "../../actions/actionAvailability.ts";

import type { CleanupRun } from "@fleetfrog/protocol/domain/activity";
import type { InspectionResult } from "@fleetfrog/protocol/domain/trash";

import type { Copy } from "./copies.ts";

export const Choice = Schema.Struct({
  id: Schema.String,
  machineId: MachineId,
  machine: Schema.String,
  mac: Schema.Boolean,
  repo: Schema.String,
  path: Schema.String,
  main: Schema.String,
  target: CleanupTarget,
  saving: Schema.Finite,
  folders: Schema.Array(BuildFolder),
});
export type Choice = typeof Choice.Type;

export function choice(copy: Copy, { builds }: { builds: boolean }): Choice | string {
  const { machine, checkout, use, repository } = copy;
  const blocked = machineBlocker(machine, "Trash");

  if (blocked) {
    return blocked;
  }

  if (machine.connection._tag !== "Online") {
    return "Offline";
  }

  const { capabilities } = machine.connection;

  if (
    !capabilities.checksCleanup ||
    ((builds || checkout.worktree._tag === "Linked") && !capabilities.clearsRebuildable)
  ) {
    return "Update the agent";
  }

  if (checkout.unavailable || checkout.status._tag !== "Read") {
    return "Status unavailable";
  }

  const { git } = checkout.status;

  if (copy.edits || git.operation) {
    return copy.git;
  }

  if (!builds && checkout.worktree._tag === "Main") {
    if (git.worktrees.length) {
      return "Has " + plural(git.worktrees.length, "worktree");
    }

    if (git.stashes.total) {
      return "Has stashes";
    }

    if (!capabilities.allowedTiers.includes("git")) {
      return "Allow Git to check the remote";
    }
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
    target.repositoryKey !== repository.key ||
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

  return {
    id: JSON.stringify([machine.id, checkout.path, target, folders]),
    machineId: machine.id,
    machine: machineLabel(machine),
    mac: machine.info.platform === "darwin",
    repo: repository.label,
    path: checkout.path,
    main: clonePath(checkout),
    target,
    folders,
    saving: builds
      ? (use.privateRebuildableBytes ?? use.rebuildableBytes)
      : checkout.worktree._tag === "Main"
        ? 0
        : (use.privateBytes ?? use.bytes),
  };
}

export function reviewRun(item: Choice, result?: InspectionResult): CleanupRun | string {
  const { machineId, target, path, main, folders } = item;

  if (!result) {
    return "Checking…";
  }

  if (result._tag === "Failed") {
    return result.message;
  }

  const { changedFiles, untrackedFiles, ignored, fingerprint } = result.inspection;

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

  if (Arr.isReadonlyArrayNonEmpty(folders)) {
    return { machineId, target, request: { _tag: "ClearRebuildable", path, folders } };
  }

  if (ignored.total && result._tag !== "WorktreeInspected") {
    return "Move " + (ignored.items[0]?.path ?? "ignored files") + " somewhere safe first";
  }

  if (result._tag === "WorktreeInspected") {
    const tree = result.inspection;

    if (ignored.total && !tree.ignoredStamp) {
      return "Update the agent to review ignored files";
    }

    if (tree.locked !== null) {
      return "Locked worktree";
    }

    if (tree.nestedRepository !== null) {
      return "Contains another repository";
    }

    if (tree.unreachableCommits) {
      return "Only this worktree holds some commits";
    }

    return {
      machineId,
      target: tree.ignoredStamp ? { ...target, reviewedIgnoredStamp: tree.ignoredStamp } : target,
      request: {
        _tag: "RemoveWorktree",
        path: main,
        worktree: path,
        fingerprint,
        deleteBranch: null,
        discardChanges: false,
      },
    };
  }

  const repo = result.inspection;

  if (repo.deletionProblem) {
    return repo.deletionProblem;
  }

  if (repo.linkedWorktrees || repo.brokenWorktrees) {
    return "Remove worktrees first";
  }

  if (repo.stashes) {
    return "Has stashes";
  }

  if (repo.submodules) {
    return "Has submodules";
  }

  if (repo.operation) {
    return "Git operation in progress";
  }

  if (repo.remote._tag !== "Fetched") {
    return "Couldn't verify the remote";
  }

  if (repo.unpushedCommits || repo.unpushedTags) {
    return "Unpushed commits or tags";
  }

  return { machineId, target, request: { _tag: "Trash", path, fingerprint, removeCaches: false } };
}
