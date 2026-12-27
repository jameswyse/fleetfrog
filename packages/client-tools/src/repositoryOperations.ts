import { Effect, Schema } from "effect";

import { PullRequestPage } from "@fleetfrog/protocol/dashboard/pullRequests";
import { Count } from "@fleetfrog/protocol/domain/count";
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

const encodePulls = Schema.encodeSync(Schema.toCodecJson(PullRequestPage));

export const repoPulls = operation(
  "repos-pulls",
  "read",
  [],
  "List open pull requests, including direct review requests without a local branch. The machine filter can still include requests with no local copy. Pages start at 0 and hold 50 rows.",
  Schema.Struct({ machine: machineFilter, page: Schema.optionalKey(Count) }),
  (client, { machine, page }) =>
    client("ReadPullRequests", { machine: machine ?? null, page: page ?? 0 }).pipe(
      requestResult,
      Effect.map(encodePulls),
    ),
);

export const reposLocal = operation(
  "repos-local",
  "read",
  [],
  "Show repository copies with uncommitted or unpushed work. Filter by repo and machine. When both are set, unfinishedElsewhere names machines where FleetFrog last saw work for that repo if none was found on the selected machine. In state, uncommitted counts changed and untracked files, ahead unpushed commits, including any only a detached HEAD holds, and behind unpulled ones. unpushedBranches counts local-only branches. unpushedBranchNames lists their names when any are known. Linked worktrees leave out the clone's stashes and branch counts. A null state or unpushedBranches couldn't be read. When unavailable is true the drive can't be read. For unavailable copies and offline machines, state is the last reading from observedAt. clean counts the rest.",
  repositoryFilter,
  (client, filter) => {
    const { repo, machine } = filter;

    return client("ReadRepositories", {}).pipe(
      requestResult,
      Effect.map((repositories) => {
        const selected = repositories.filter(({ key }) => repo === undefined || key === repo);

        const copies = selected.flatMap((repository) =>
          repository.copies.filter(
            ({ machineId }) => machine === undefined || machineId === machine,
          ),
        );

        const unfinished = new Set(
          copies.filter(
            ({ state, unavailable }) => unavailable || state === null || hasLocalWork(state),
          ),
        );

        return {
          ...unfinishedElsewhere(selected, filter),
          repositories: selected
            .map((repository) => ({
              ...repository,
              copies: repository.copies.filter((copy) => unfinished.has(copy)),
            }))
            .filter((repository) => repository.copies.length > 0),
          clean: copies.length - unfinished.size,
        };
      }),
    );
  },
);
