import { Effect, Schema } from "effect";

import { hasLocalWork, type RepositoryCopies } from "@fleetfrog/protocol/projects";

import { machineFilter, operation, requestResult } from "./operation.ts";

export const repositoryFilter = Schema.Struct({
  repo: Schema.optionalKey(Schema.String),
  machine: machineFilter,
});

export function unfinishedElsewhere(
  repositories: readonly RepositoryCopies[],
  { repo, machine }: typeof repositoryFilter.Type,
) {
  if (repo === undefined || machine === undefined) {
    return {};
  }

  const copies = repositories.find(({ key }) => key === repo)?.copies ?? [];

  const withWork = copies.filter(
    ({ state }) =>
      state !== null && hasLocalWork({ ...state, unpushedBranches: state.unpushedBranches ?? 0 }),
  );

  if (withWork.some(({ machineId }) => machineId === machine)) {
    return {};
  }

  const names = [...new Set(withWork.map(({ machine: label }) => label))].toSorted();

  return names.length > 0 ? { unfinishedElsewhere: names } : {};
}

export const repositoryOperations = [
  operation(
    "repos-list",
    "read",
    [],
    "List repositories and working copies, including clean ones. Filter by repository key or machine ID. Each main copy lists its unpushed branch names when known. When repo and machine are set, unfinishedElsewhere names other machines where FleetFrog last saw unfinished work for that repo if none was found on the selected machine. See repos-local for details.",
    repositoryFilter,
    (client, filter) => {
      const { repo, machine } = filter;

      return client("ReadRepositories", {}).pipe(
        requestResult,
        Effect.map((all) => ({
          ...unfinishedElsewhere(all, filter),
          repositories: all
            .filter(({ key }) => repo === undefined || key === repo)
            .map((repository) => ({
              ...repository,
              copies: repository.copies.filter(
                ({ machineId }) => machine === undefined || machineId === machine,
              ),
            }))
            .filter(({ copies }) => copies.length > 0),
        })),
      );
    },
  ),
] as const;
