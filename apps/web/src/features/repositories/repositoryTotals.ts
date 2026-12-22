import type { CellSummary } from "./cellSummary.ts";

export interface RepositoryTotals {
  readonly total: number;
  readonly cloned: number;
  readonly problems: number;
  readonly uncommitted: number;
  readonly toPush: number;
  readonly toPull: number;
}

export function repositoryTotals(
  repositories: ReadonlyArray<ReadonlyArray<CellSummary>>,
): RepositoryTotals {
  const count = (matches: (cell: CellSummary) => boolean) =>
    repositories.filter((cells) => cells.some(matches)).length;

  return {
    total: repositories.length,
    cloned: count(() => true),
    problems: count(({ problem }) => problem !== null),
    uncommitted: count(({ changes }) => changes > 0),
    toPush: count(({ toPush }) => toPush),
    toPull: count(({ toPull }) => toPull),
  };
}
