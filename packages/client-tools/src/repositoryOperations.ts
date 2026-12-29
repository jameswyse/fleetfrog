import { Effect, Schema } from "effect";

import { PullRequestPage } from "@fleetfrog/protocol/dashboard/pullRequests";
import { Count } from "@fleetfrog/protocol/domain/count";
import { PullRequestSortBy } from "@fleetfrog/protocol/domain/preferences";
import { hasLocalWork, type RepositoryCopies } from "@fleetfrog/protocol/projects";

import { machineFilter, operation, requestResult } from "./operation.ts";

import type { Client } from "@fleetfrog/protocol/dashboard/clientApi";

export const repositoryFilter = Schema.Struct({
  repo: Schema.optionalKey(Schema.String),
  machine: machineFilter,
});

const unfinishedElsewhere = Effect.fnUntraced(function* (
  client: Client,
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

  if (withWork.length === 0 || withWork.some(({ machineId }) => machineId === machine)) {
    return {};
  }

  const machines = yield* client("ReadMachines", {}).pipe(requestResult);
  const byLabel = Map.groupBy(machines, ({ label }) => label);

  const elsewhere = new Set(
    withWork.map(({ machineId, machine: label }) =>
      byLabel.get(label)?.length === 1 ? label : `${label} (${machineId})`,
    ),
  );

  return { unfinishedElsewhere: [...elsewhere].toSorted() };
});

export const repositoryOperations = [
  operation(
    "repos-list",
    "read",
    [],
    "List repositories and working copies, including clean ones. Filter by repository key or machine ID. Each main copy lists its unpushed branch names when known. When repo and machine are set, unfinishedElsewhere names other machines where FleetFrog last saw unfinished work for that repo if none was found on the selected machine. An ID follows the label when the name could be ambiguous. See repos-local for details.",
    repositoryFilter,
    (client, filter) => {
      const { repo, machine } = filter;

      return client("ReadRepositories", {}).pipe(
        requestResult,
        Effect.flatMap(
          Effect.fnUntraced(function* (all) {
            const elsewhere = yield* unfinishedElsewhere(client, all, filter);

            return {
              ...elsewhere,
              repositories: all
                .filter(({ key }) => repo === undefined || key === repo)
                .map((repository) => ({
                  ...repository,
                  copies: repository.copies.filter(
                    ({ machineId }) => machine === undefined || machineId === machine,
                  ),
                }))
                .filter(({ copies }) => copies.length > 0),
            };
          }),
        ),
      );
    },
  ),
] as const;

const encodePulls = Schema.encodeSync(
  Schema.toCodecJson(
    Schema.Struct({ ...PullRequestPage.fields, transferHint: Schema.optionalKey(Schema.String) }),
  ),
);

export const repoPulls = operation(
  "repos-pulls",
  "read",
  [],
  "List open pull requests with merge status, reviewers, comment counts, checks, changed line counts, timestamps and local copies. Reviewer lists marked partial are incomplete. Sort by updated (newest first by default) or another column. Group by repo to keep each repo together. Each checkout can include the last session you can read in that folder. The machine filter can still include requests with no local copy. Pages start at 0 and hold 50 rows.",
  Schema.Struct({
    machine: machineFilter,
    page: Schema.optionalKey(Count),
    sort: Schema.optionalKey(PullRequestSortBy),
    direction: Schema.optionalKey(Schema.Literals(["asc", "desc"])),
    groupByRepo: Schema.optionalKey(Schema.Boolean),
  }),
  (client, { machine, page, sort, direction, groupByRepo }) =>
    client("ReadPullRequests", {
      machine: machine ?? null,
      page: page ?? 0,
      sort: {
        by: sort ?? "updated",
        descending: direction ? direction === "desc" : sort !== "title",
      },
      groupByRepo: groupByRepo ?? true,
    }).pipe(
      requestResult,
      Effect.map((result) => ({
        ...result,
        ...(result.transferred?.length && {
          transferHint:
            "Pull requests from repos in transferred are hidden because the owner changed. Verify each new clone URL on GitHub, then run git remote set-url origin <new-url> in each clone. After FleetFrog rescans, use Edit repo in each linked project to select the new GitHub path.",
        }),
      })),
      Effect.map(encodePulls),
    ),
);

export const reposLocal = operation(
  "repos-local",
  "read",
  [],
  "Show repository copies with uncommitted or unpushed work. Filter by repo and machine. When both are set, unfinishedElsewhere names machines where FleetFrog last saw work for that repo if none was found on the selected machine. An ID follows the label when the name could be ambiguous. In state, uncommitted counts changed and untracked files, ahead unpushed commits, including any only a detached HEAD holds, and behind unpulled ones. unpushedBranches counts local-only branches. unpushedBranchNames lists their names when any are known. Linked worktrees leave out the clone's stashes and branch counts. A null state or unpushedBranches couldn't be read. When unavailable is true the drive can't be read. For unavailable copies and offline machines, state is the last reading from observedAt. clean counts the rest.",
  repositoryFilter,
  (client, filter) => {
    const { repo, machine } = filter;

    return client("ReadRepositories", {}).pipe(
      requestResult,
      Effect.flatMap(
        Effect.fnUntraced(function* (repositories) {
          const elsewhere = yield* unfinishedElsewhere(client, repositories, filter);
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
            ...elsewhere,
            repositories: selected
              .map((repository) => ({
                ...repository,
                copies: repository.copies.filter((copy) => unfinished.has(copy)),
              }))
              .filter((repository) => repository.copies.length > 0),
            clean: copies.length - unfinished.size,
          };
        }),
      ),
    );
  },
);
