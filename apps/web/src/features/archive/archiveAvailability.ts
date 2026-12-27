import { archivePlan, unarchivePlan } from "@fleetfrog/protocol/domain/archivePlan";

import { machineBlocker } from "../actions/actionAvailability.ts";

import type { ArchivePlan, UnarchivePlan } from "@fleetfrog/protocol/domain/archivePlan";
import type { Checkout } from "@fleetfrog/protocol/domain/checkout";
import type { Fleet, Machine } from "@fleetfrog/protocol/domain/fleet";

interface Copy {
  readonly machine: Machine;
  readonly checkout: Checkout;
}

export function planArchive(copy: Copy): ArchivePlan {
  const blocked = machineBlocker(copy.machine, "Archive");

  return blocked === null ? archivePlan(copy) : { _tag: "Blocked", reason: blocked };
}

export function planUnarchive(copy: Copy): UnarchivePlan {
  const blocked = machineBlocker(copy.machine, "Unarchive");

  return blocked === null ? unarchivePlan(copy) : { _tag: "Blocked", reason: blocked };
}

export function archivedCheckouts(fleet: Fleet) {
  const machines = new Map(fleet.machines.map((machine) => [machine.id, machine]));

  return fleet.archive.flatMap((repository) =>
    repository.checkouts.flatMap(({ machineId, checkout }) => {
      const machine = machines.get(machineId);

      return machine === undefined || (checkout.worktree._tag === "Linked" && !checkout.unavailable)
        ? []
        : [{ repository, machine, checkout }];
    }),
  );
}
