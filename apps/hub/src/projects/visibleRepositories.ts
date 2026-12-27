import { repositoryCopies } from "./repositoryCopies.ts";

import type { ProjectSelection } from "@fleetfrog/protocol/dashboard/clientGrants";
import type { Fleet } from "@fleetfrog/protocol/domain/fleet";
import type { ProjectSnapshot, RepositoryCopies } from "@fleetfrog/protocol/projects";

export function visibleRepositories(
  fleet: Fleet,
  snapshot: ProjectSnapshot,
  selection: ProjectSelection,
): ReadonlyArray<RepositoryCopies> {
  const repositories = repositoryCopies(fleet);

  return selection === "all"
    ? [...repositories.values()].map(({ key, name, label, copies }) => ({
        key,
        label,
        ...(label !== name && { name }),
        copies,
      }))
    : snapshot.repositories.map((repository) => ({
        ...repository,
        copies: repositories.get(repository.key)?.copies ?? [],
      }));
}
