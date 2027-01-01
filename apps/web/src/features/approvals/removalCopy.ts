import { Predicate } from "effect";

import { operationNames } from "#/features/actions/actionCopy.ts";
import { brokenClones } from "#/features/cleanup/borrowingClones.ts";
import { formatBytes } from "#/ui/formatBytes.ts";
import { plural } from "#/ui/plural.ts";

import type {
  ApprovalFindings,
  FoundItems,
  FoundKind,
  TrashedItem,
} from "@fleetfrog/protocol/dashboard/approvals";

import type { Phase } from "./approvalCopy.ts";

export type Copy = Extract<ApprovalFindings, { _tag: "DeleteCopy" }>;
export type Worktree = Extract<ApprovalFindings, { _tag: "RemoveWorktree" }>;
export type Trash = Extract<ApprovalFindings, { _tag: "EmptyTrash" }>;

const list = new Intl.ListFormat("en-AU", { type: "conjunction" });

export const foundHeadings = {
  UnpushedBranch: "Unpushed branches",
  CommitOnNoBranch: "Unpushed commits on no branch",
  ChangedFile: "Changed files",
  NewFile: "Untracked files",
  IgnoredFile: "Ignored files",
  Stash: "Stashes",
  UnpushedTag: "Unpushed tags",
  TrashedBranch: "Branches in the Trash",
  TrashedStash: "Stashes in the Trash",
  Cache: "Caches",
} satisfies Record<FoundKind, string>;

const files: ReadonlySet<FoundKind> = new Set(["ChangedFile", "NewFile", "IgnoredFile"]);
const stashes: ReadonlySet<FoundKind> = new Set(["Stash", "TrashedStash"]);

function countOf(found: ReadonlyArray<FoundItems>, kinds: ReadonlySet<FoundKind>) {
  return found
    .filter(({ kind }) => kinds.has(kind))
    .reduce((total, group) => total + group.total, 0);
}

const counted = (parts: ReadonlyArray<readonly [number, string, string?]>) =>
  parts.flatMap(([count, one, several]) => (count > 0 ? [plural(count, one, several)] : []));

export function lossesOf(findings: Copy | Worktree) {
  const { lost } = findings;

  return counted([
    [findings._tag === "DeleteCopy" ? findings.unpushedCommits : 0, "unpushed commit"],
    [countOf(lost, files), "file or folder", "files and folders"],
    [countOf(lost, stashes), "stash", "stashes"],
    [countOf(lost, new Set(["UnpushedTag"])), "unpushed tag"],
    [countOf(lost, new Set(["TrashedBranch"])), "branch in the Trash", "branches in the Trash"],
  ]);
}

export function trashedItems({ items }: Trash) {
  const count = (kind: Trash["items"][number]["kind"]) =>
    items.filter((item) => item.kind === kind).length;

  return list.format(
    counted([
      [count("Checkout"), "copy", "copies"],
      [count("Branch"), "branch", "branches"],
      [count("Stash"), "stash", "stashes"],
    ]),
  );
}

export const joined = (parts: ReadonlyArray<string>) => list.format(parts);

export const sentences = (parts: ReadonlyArray<string | false | null>) =>
  parts.filter(Predicate.isString);

const remoteNote = ({ remote }: Copy) =>
  sentences([
    remote._tag === "NoRemote" && "It has no remote, so every commit and tag is only here.",
    remote._tag === "Unreachable" &&
      `FleetFrog couldn't fetch from its remotes (${remote.message}). It compared commits with the last fetch, and didn't check whether tags are pushed.`,
  ]);

function cacheNote({ caches }: Copy | Worktree) {
  if (caches === null) {
    return null;
  }

  const size = caches.items.reduce((total, { sizeBytes = 0 }) => total + sizeBytes, 0);
  const shown = caches.items.slice(0, 5).map(({ name }) => name);
  const more = caches.total - shown.length;

  return `Caches go too, and tools rebuild them: ${joined([...shown, ...(more > 0 ? [`${more.toLocaleString()} more`] : [])])} (${caches.total > caches.items.length ? "at least " : ""}${formatBytes(size)}).`;
}

export const copyNotes = (copy: Copy) =>
  sentences([
    copy.borrowingClones !== undefined && brokenClones(copy.borrowingClones, "Delete"),
    ...remoteNote(copy),
    copy.operation !== null && `${operationNames[copy.operation]} is in progress here.`,
    copy.submodules > 0 &&
      `It has ${plural(copy.submodules, "submodule")}. FleetFrog didn't check ${copy.submodules === 1 ? "its" : "their"} branches and changes.`,
    copy.brokenWorktrees > 0 &&
      `Git's records of ${plural(copy.brokenWorktrees, "broken worktree")} go with it.`,
    cacheNote(copy),
  ]);

const goTo = { Stash: "a new stash in the repo", Trash: "the Trash" } satisfies Record<
  Worktree["changesGoTo"],
  string
>;

export const changesNote = ({ changesGoTo }: Worktree) =>
  `These changes go to ${goTo[changesGoTo]}, so you can get them back:`;

export const worktreeNotes = (worktree: Worktree) =>
  sentences([
    worktree.missing !== null &&
      (worktree.missing.parentMissing
        ? "Its folder and the folder above it are gone, perhaps on a disk that isn't connected. If the disk comes back, the folder is still there, but Git no longer treats it as a worktree."
        : "Its folder is already gone, so this only removes Git's record of it."),
    worktree.branch !== null && `Its branch, ${worktree.branch}, stays in the repo.`,
    worktree.detachedCommits > 0 &&
      `${plural(worktree.detachedCommits, "commit")} that no branch has ${worktree.detachedCommits === 1 ? "goes" : "go"} to the Trash as a branch.`,
    worktree.locked !== null &&
      (worktree.locked === ""
        ? "It's locked against removal. This removes it anyway."
        : `It's locked against removal (“${worktree.locked}”). This removes it anyway.`),
    cacheNote(worktree),
  ]);

const trashedKinds = { Checkout: "Copy", Branch: "Branch", Stash: "Stash" } satisfies Record<
  Trash["items"][number]["kind"],
  string
>;

export function trashedNote(
  { kind, branch, folder, commit, sizeBytes, repository, machine, worktrees }: TrashedItem,
  { severalMachines }: { severalMachines: boolean },
) {
  return sentences([
    kind === "Checkout" ? trashedKinds[kind] : `${trashedKinds[kind]} from ${repository}`,
    folder !== null && `in ${folder}`,
    branch !== null && `on ${branch}`,
    commit !== null && `at ${commit}`,
    sizeBytes !== null && formatBytes(sizeBytes),
    severalMachines && machine,
    worktrees.length > 0 &&
      `with ${worktrees.length === 1 ? "worktree" : "worktrees"} ${joined(worktrees)}`,
  ]).join(", ");
}

export const trashedContentsNote =
  "FleetFrog can't list what's inside a copy in the Trash. If you're not sure about one, decline this and restore it first.";

export const trashNotes = ({ items }: Trash, phase: Phase) =>
  sentences([
    phase === "Waiting" && items.some(({ kind }) => kind === "Checkout") && trashedContentsNote,
    items.some(({ kind }) => kind !== "Checkout") &&
      "Git removes the commits of a deleted branch or stash the next time it cleans up the repo.",
    phase === "Waiting" && "Anything that went to the Trash after this was asked stays there.",
  ]);
