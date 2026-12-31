import { Equal } from "effect";

import { machineLabel } from "./fleet.ts";

import type { Fleet } from "./fleet.ts";
import type { SharedArchiveEntry } from "./sharedArchive.ts";

type Entry = typeof SharedArchiveEntry.Type;

export function archiveCopies(
  fleet: Pick<Fleet, "repositories" | "machines">,
  entries: readonly Entry[],
  entry: Entry,
) {
  const repository = fleet.repositories.find((repo) => repo.key === entry.repositoryKey);

  const checkoutMachines = fleet.machines
    .filter((machine) =>
      repository?.checkouts.some(
        ({ machineId, checkout }) =>
          machineId === machine.id && !checkout.unavailable && checkout.worktree._tag === "Main",
      ),
    )
    .map(machineLabel);

  const matchingIds = entries.flatMap(({ record, deleting }) =>
    !deleting &&
    record.id !== entry.record.id &&
    Equal.equals(record.filesHash, entry.record.filesHash)
      ? [record.id]
      : [],
  );

  return { checkoutMachines, matchingIds };
}
