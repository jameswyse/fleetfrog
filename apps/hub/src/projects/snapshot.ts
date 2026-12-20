import { DateTime } from "effect";

import { machineLabel } from "@fleetfrog/protocol/domain/fleet";

import type { Fleet } from "@fleetfrog/protocol/domain/fleet";
import type { ProjectSnapshot } from "@fleetfrog/protocol/projects";

import type { SavedProject } from "./model.ts";

export function snapshot(saved: readonly SavedProject[], fleet: Fleet): ProjectSnapshot {
  const machines = new Map(fleet.machines.map((machine) => [machine.id, machine]));

  const checkouts = new Map<string, Fleet["repositories"][number]["checkouts"]>(
    fleet.repositories.map((repo) => [repo.key, repo.checkouts]),
  );

  for (const repo of fleet.archive) {
    checkouts.set(repo.key, [...(checkouts.get(repo.key) ?? []), ...repo.checkouts]);
  }

  return {
    machines: fleet.machines.map((machine) => ({
      machineId: machine.id,
      label: machineLabel(machine),
    })),
    repositories: fleet.repositories.map(({ key, label }) => ({ key, label })),
    projects: saved.map(({ projectId, name, revision, links, references }) => ({
      projectId,
      name,
      revision,
      references,
      links: links.map((link) => ({
        ...link,
        copies: (checkouts.get(link.key) ?? []).flatMap(({ machineId, checkout }) => {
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
            },
          ];
        }),
      })),
    })),
  };
}
