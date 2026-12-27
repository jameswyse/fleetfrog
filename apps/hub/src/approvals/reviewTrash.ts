import { Array as Arr, Schema } from "effect";

import { TrashTarget } from "@fleetfrog/protocol/domain/action";
import { homeRelative } from "@fleetfrog/protocol/domain/cloneDestination";
import { machineLabel } from "@fleetfrog/protocol/domain/fleet";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { trashEntries } from "@fleetfrog/protocol/domain/trashEntries";

import { itemKey, machineProblem } from "../client/cleanupPage.ts";
import { revisionOf } from "../client/settingActions.ts";
import { showUnseen } from "./untrustedText.ts";

import type { ApprovalFindings } from "@fleetfrog/protocol/dashboard/approvals";
import type { TargetedRun } from "@fleetfrog/protocol/domain/activity";
import type { Fleet } from "@fleetfrog/protocol/domain/fleet";
import type { TrashEntry } from "@fleetfrog/protocol/domain/trashEntries";

const TrashItem = Schema.Struct({ machineId: MachineId, item: TrashTarget });

export const TrashDeletion = Schema.Struct({ items: Schema.NonEmptyArray(TrashItem) });
type TrashDeletion = typeof TrashDeletion.Type;

type TrashedItem = Extract<ApprovalFindings, { _tag: "EmptyTrash" }>["items"][number];

const titles = {
  Checkout: (name) => name,
  Branch: (name) => `branch ${name}`,
  Stash: (name) => `stash ${name}`,
} satisfies Record<TrashedItem["kind"], (name: string) => string>;

const commitLabel = ({ sha, subject }: { readonly sha: string; readonly subject: string }) =>
  showUnseen(`${sha.slice(0, 7)} ${subject}`.trimEnd());

function describeItem({
  machine,
  repositoryLabel,
  target,
  deletedAt,
  item,
}: TrashEntry): TrashedItem {
  const shown = (path: string) =>
    showUnseen(homeRelative(path, machine.info.homeDirectory) ?? path);

  const shared = {
    kind: item._tag,
    machine: showUnseen(machineLabel(machine)),
    repository: showUnseen(repositoryLabel),
    trashedAt: deletedAt,
    branch: null,
    folder: target._tag === "Checkout" ? null : shown(target.path),
    commit: null,
    sizeBytes: null,
    worktrees: [],
  };

  if (item._tag === "Branch") {
    return { ...shared, name: showUnseen(item.branch.name), commit: commitLabel(item.branch) };
  }

  if (item._tag === "Stash") {
    return {
      ...shared,
      name: showUnseen(item.stash.message),
      commit: commitLabel({ sha: item.stash.sha, subject: "" }),
    };
  }

  const { originalPath, branch, lastCommit, sizeBytes, worktrees } = item.checkout;

  return {
    ...shared,
    name: shown(originalPath),
    branch: branch && showUnseen(branch),
    commit: lastCommit && commitLabel(lastCommit),
    sizeBytes,
    worktrees: worktrees.map((tree) => shown(tree.originalPath)),
  };
}

export function findTrash(fleet: Fleet, { items }: TrashDeletion) {
  const asked = new Set(items.map(({ machineId, item }) => itemKey(machineId, item)));

  const entries = trashEntries(fleet)
    .filter(({ machine, target }) => asked.has(itemKey(machine.id, target)))
    .toSorted(
      ({ item: left }, { item: right }) =>
        (right._tag === "Checkout" ? right.checkout.sizeBytes : -1) -
        (left._tag === "Checkout" ? left.checkout.sizeBytes : -1),
    );

  const machines = Arr.dedupe(entries.map(({ machine }) => machineLabel(machine)));
  const found = entries.map(describeItem);
  const [only] = found;

  return {
    title:
      found.length === 1 && only
        ? titles[only.kind](only.name)
        : `${found.length || asked.size} items in the Trash`,
    machine: machines.length === 1 ? machines[0] : undefined,
    facts: entries.map(({ machine, target, deletedAt }, index) => [
      itemKey(machine.id, target),
      machine.pairedAt,
      deletedAt,
      found[index],
    ]),
    problem: entries.length
      ? (entries.map(({ machine }) => machineProblem(machine, "Purge")).find(Boolean) ?? null)
      : "Nothing this asked to delete is in the Trash any more.",
    runs: entries.map(({ machine, target }): TargetedRun => ({
      machineId: machine.id,
      request: { _tag: "Purge", target },
    })),
    describe: (): ApprovalFindings | null =>
      entries.length
        ? { _tag: "EmptyTrash", items: found, alreadyGone: asked.size - entries.length }
        : null,
  };
}

export function trashDeletionRequest(fleet: Fleet, deletion: TrashDeletion) {
  const { title, machine, facts } = findTrash(fleet, deletion);
  const keys = deletion.items.map(({ machineId, item }) => itemKey(machineId, item)).toSorted();

  return {
    target: revisionOf("EmptyTrash", keys),
    name: title,
    ...(machine !== undefined && { machine }),
    input: deletion,
    seen: [],
    revision: revisionOf("EmptyTrash", facts),
  };
}
