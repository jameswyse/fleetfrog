import { Order } from "effect";

import { machineLabel } from "@fleetfrog/protocol/domain/fleet";

import { repositoryCopies } from "./repositoryCopies.ts";

import type { SavedProject } from "@fleetfrog/domain/Project/SavedProject";
import type { ProjectSelection } from "@fleetfrog/protocol/dashboard/clientGrants";
import type { Fleet } from "@fleetfrog/protocol/domain/fleet";
import type { ProjectSnapshot } from "@fleetfrog/protocol/projects";

export function projectSnapshot(
  saved: readonly SavedProject[],
  fleet: Fleet,
  selection: ProjectSelection,
): ProjectSnapshot {
  const repositories = repositoryCopies(fleet);
  const allowed = selection === "all" ? null : new Set(selection);
  const selected = allowed ? saved.filter((item) => allowed.has(item.projectId)) : saved;

  const projects = selected.map(({ projectId, name, revision, links, references }) => ({
    projectId,
    name,
    revision,
    references,
    links: links.map((link) => ({
      ...link,
      copies: repositories.get(link.key)?.copies ?? [],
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
