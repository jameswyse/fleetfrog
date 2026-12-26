import { DateTime } from "effect";

import { machineLabel } from "@fleetfrog/protocol/domain/fleet";

import { workingState } from "./workingState.ts";

import type { Fleet, MachineCheckout } from "@fleetfrog/protocol/domain/fleet";
import type { ProjectCopy, RepositoryCopies } from "@fleetfrog/protocol/projects";

export function repositoryCopies(fleet: Fleet) {
  const machines = new Map(fleet.machines.map((machine) => [machine.id, machine]));

  const describe = ({ machineId, checkout }: MachineCheckout): readonly ProjectCopy[] => {
    const machine = machines.get(machineId);

    if (!machine) {
      return [];
    }

    const head = checkout.status._tag === "Read" ? checkout.status.git.head : null;

    return [
      {
        machineId,
        machine: machineLabel(machine),
        path: checkout.path,
        worktree: checkout.worktree._tag === "Linked" ? checkout.worktree.mainPath : null,
        branch: head && head._tag !== "Detached" ? head.name : null,
        archived: checkout.placement._tag === "Archive",
        online: machine.connection._tag === "Online",
        observedAt: DateTime.formatIso(checkout.scannedAt),
        ...(checkout.unavailable && { unavailable: checkout.unavailable }),
        state: workingState(checkout),
      },
    ];
  };

  const repositories = new Map<string, RepositoryCopies & { readonly name: string }>();

  for (const { key, name, label, checkouts } of [...fleet.repositories, ...fleet.archive]) {
    const active = repositories.get(key) ?? { key, name, label, copies: [] };
    repositories.set(key, {
      ...active,
      copies: [...active.copies, ...checkouts.flatMap(describe)],
    });
  }

  return repositories;
}
