import { cellFor } from "../repositories/cellSummary.ts";
import { shownMachines } from "../repositories/machineColumns.ts";
import { latestCommitAt } from "../repositories/repositoryLayout.ts";
import { repositoryTitle } from "./projectLabels.ts";

import type { Machine, Repository } from "@fleetfrog/protocol/domain/fleet";
import type { GridColumns } from "@fleetfrog/protocol/domain/preferences";
import type { RepositorySort } from "@fleetfrog/protocol/domain/repositoryLayout";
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
  columns?: GridColumns,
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

  const machines = columns
    ? shownMachines(
        fleet.machines,
        links.length === 1 ? { ...columns, hiddenColumns: [] } : columns,
      )
    : fleet.machines;

  return {
    machines: machines.filter(({ id }) => repositories.some(({ cells }) => cells.has(id))),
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

export function sortedCopies(
  rows: ReadonlyArray<RepositoryCopies>,
  sort: RepositorySort,
): ReadonlyArray<RepositoryCopies> {
  switch (sort) {
    case "attention":
      return attentionFirst(rows);
    case "name":
      return rows.toSorted((a, b) =>
        a.title.localeCompare(b.title, undefined, { numeric: true, sensitivity: "base" }),
      );
    case "updated":
      return rows
        .map((row) => ({ row, time: row.repository && latestCommitAt(row.repository) }))
        .toSorted((a, b) => (b.time ?? 0) - (a.time ?? 0))
        .map(({ row }) => row);

    default: {
      const _exhaustive: never = sort;

      return _exhaustive;
    }
  }
}
