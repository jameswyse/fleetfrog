import { DateTime, Order } from "effect";

import { machineLabel } from "@fleetfrog/protocol/domain/fleet";

import type { SavedProject } from "@fleetfrog/domain/Project/SavedProject";
import type { ProjectSelection } from "@fleetfrog/protocol/dashboard/clientGrants";
import type { Fleet } from "@fleetfrog/protocol/domain/fleet";
import type { ProjectSnapshot } from "@fleetfrog/protocol/projects";

export function projectSnapshot(
  saved: readonly SavedProject[],
  fleet: Fleet,
  selection: ProjectSelection,
): ProjectSnapshot {
  const machines = new Map(fleet.machines.map((machine) => [machine.id, machine]));

  const repositories = new Map<string, Fleet["repositories"][number]>(
    fleet.repositories.map((repo) => [repo.key, repo]),
  );

  for (const archived of fleet.archive) {
    const active = repositories.get(archived.key);
    repositories.set(
      archived.key,
      active ? { ...active, checkouts: [...active.checkouts, ...archived.checkouts] } : archived,
    );
  }

  const allowed = selection === "all" ? null : new Set(selection);
  const selected = allowed ? saved.filter((item) => allowed.has(item.projectId)) : saved;

  const projects = selected.map(({ projectId, name, revision, links, references }) => ({
    projectId,
    name,
    revision,
    references,
    links: links.map((link) => ({
      ...link,
      copies: (repositories.get(link.key)?.checkouts ?? []).flatMap(({ machineId, checkout }) => {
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
  }));

  const machineIds = new Set<string>();
  const keys = new Set<string>();

  if (allowed) {
    for (const { references, links } of projects) {
      for (const { target } of references) {
        if (target._tag === "Folder") {
          machineIds.add(target.machineId);
        }
      }

      for (const { key, copies } of links) {
        keys.add(key);

        for (const { machineId } of copies) {
          machineIds.add(machineId);
        }
      }
    }
  }

  return {
    projects,
    machines: fleet.machines
      .filter((machine) => !allowed || machineIds.has(machine.id))
      .map((machine) => ({
        machineId: machine.id,
        label: machineLabel(machine),
        features: machine.features,
      })),
    repositories: allowed
      ? Array.from(repositories.values())
          .filter((repo) => keys.has(repo.key))
          .map(({ key, name }) => ({ key, label: name }))
          .toSorted((a, b) => Order.String(a.key, b.key))
      : fleet.repositories.map(({ key, label }) => ({ key, label })),
  };
}
