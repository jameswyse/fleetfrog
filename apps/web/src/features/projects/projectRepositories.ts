import { cellFor } from "../repositories/cellSummary.ts";
import { repositoryTitle } from "./projectLabels.ts";

import type { Machine, Repository } from "@fleetfrog/protocol/domain/fleet";
import type { ProjectLink } from "@fleetfrog/protocol/projects";

import type { CellSummary } from "../repositories/cellSummary.ts";
import type { RepositoryFleet } from "../repositories/repositoryFleet.ts";

export interface RepositoryCopies {
  readonly key: string;
  readonly title: string;
  readonly link: ProjectLink;
  readonly repository: Repository | null;
  readonly cells: ReadonlyMap<string, CellSummary>;
}

export interface ProjectRepositories {
  readonly machines: ReadonlyArray<Machine>;
  readonly repositories: ReadonlyArray<RepositoryCopies>;
}

export function projectRepositories(
  links: ReadonlyArray<ProjectLink>,
  fleet: RepositoryFleet,
): ProjectRepositories {
  const found = new Map(
    fleet.repositories.map((repository) => [String(repository.key), repository]),
  );

  const repositories = links.map((link) => {
    const repository = found.get(link.key) ?? null;

    const cells = new Map(
      fleet.machines.flatMap(({ id }) => {
        const cell = repository === null ? null : cellFor(repository, id);

        return cell === null ? [] : [[id, cell] as const];
      }),
    );

    return { key: link.key, title: repositoryTitle(link), link, repository, cells };
  });

  return {
    machines: fleet.machines.filter(({ id }) => repositories.some(({ cells }) => cells.has(id))),
    repositories,
  };
}

const urgency = ({ cells }: RepositoryCopies) => {
  const copies = [...cells.values()];

  if (copies.some(({ problem }) => problem !== null)) {
    return 0;
  }

  if (copies.some(({ changes }) => changes > 0)) {
    return 1;
  }

  return copies.some(({ ahead, behind, remoteMoved }) => ahead + behind > 0 || remoteMoved) ? 2 : 3;
};

export const attentionFirst = (repositories: ReadonlyArray<RepositoryCopies>) =>
  repositories.toSorted((left, right) => urgency(left) - urgency(right));
