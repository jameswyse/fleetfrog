import { clonePath } from "./checkout.ts";
import { repositoryKey } from "./repositoryIdentity.ts";

import type { DateTime } from "effect";

import type { TrashTarget } from "./action.ts";
import type { DeletedBranch, DroppedStash } from "./checkout.ts";
import type { Fleet, Machine } from "./fleet.ts";
import type { RepositoryKey } from "./repositoryIdentity.ts";
import type { RecordedTrashedCheckout } from "./trash.ts";

export interface TrashEntry {
  readonly key: string;
  readonly machine: Machine;
  readonly repositoryKey: RepositoryKey;
  readonly repositoryLabel: string;
  readonly target: TrashTarget;
  readonly deletedAt: DateTime.Utc;
  readonly item:
    | { readonly _tag: "Branch"; readonly branch: DeletedBranch }
    | { readonly _tag: "Stash"; readonly stash: DroppedStash }
    | { readonly _tag: "Checkout"; readonly checkout: RecordedTrashedCheckout };
}

export function trashEntries(fleet: Fleet): ReadonlyArray<TrashEntry> {
  const machines = new Map(fleet.machines.map((machine) => [machine.id, machine]));
  const repositories = [...fleet.repositories, ...fleet.archive];
  const labels = new Map(repositories.map(({ key, label }) => [key, label]));

  const refs = repositories.flatMap((repository) =>
    repository.checkouts.flatMap(({ machineId, checkout }) => {
      const machine = machines.get(machineId);

      if (machine === undefined || checkout.unavailable || checkout.status._tag !== "Read") {
        return [];
      }

      const { git } = checkout.status;

      const branches = git.deletedBranches.items.map(
        (branch) =>
          ({
            key: `${machineId}:${clonePath(checkout)}:${branch.ref}`,
            machine,
            repositoryKey: repository.key,
            repositoryLabel: repository.label,
            target: { _tag: "Branch", path: checkout.path, ref: branch.ref },
            deletedAt: branch.deletedAt,
            item: { _tag: "Branch", branch },
          }) satisfies TrashEntry,
      );

      const stashes = git.droppedStashes.items.map(
        (stash) =>
          ({
            key: `${machineId}:${clonePath(checkout)}:${stash.ref}`,
            machine,
            repositoryKey: repository.key,
            repositoryLabel: repository.label,
            target: { _tag: "Stash", path: checkout.path, ref: stash.ref },
            deletedAt: stash.droppedAt,
            item: { _tag: "Stash", stash },
          }) satisfies TrashEntry,
      );

      return [...branches, ...stashes];
    }),
  );

  const checkouts = fleet.machines.flatMap((machine) =>
    machine.trash.map((checkout) => {
      const key = repositoryKey(checkout.identity);

      return {
        key: `${machine.id}:${checkout.id}`,
        machine,
        repositoryKey: key,
        repositoryLabel: labels.get(key) ?? checkout.directoryName,
        target: { _tag: "Checkout", id: checkout.id },
        deletedAt: checkout.trashedAt,
        item: { _tag: "Checkout", checkout },
      } satisfies TrashEntry;
    }),
  );

  const shared = new Map(refs.map((entry) => [entry.key, entry]));

  return [...shared.values(), ...checkouts].toSorted(
    (left, right) => right.deletedAt.epochMilliseconds - left.deletedAt.epochMilliseconds,
  );
}

export function sameTarget(left: TrashTarget, right: TrashTarget): boolean {
  if (left._tag === "Checkout") {
    return right._tag === "Checkout" && right.id === left.id;
  }

  return right._tag === left._tag && right.path === left.path && right.ref === left.ref;
}
