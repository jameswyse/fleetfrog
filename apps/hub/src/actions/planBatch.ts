import { Array as Arr, Effect, Option } from "effect";

import {
  MachineNotFound,
  NoCloneSource,
  NothingToRun,
  RepositoryNotFound,
} from "@fleetfrog/protocol/dashboard/rpcs";
import { requestTier } from "@fleetfrog/protocol/domain/action";
import { actionBlocker } from "@fleetfrog/protocol/domain/actionAvailability";
import { ActionScope, BatchRequest, cleanupPath } from "@fleetfrog/protocol/domain/activity";
import { clonePath } from "@fleetfrog/protocol/domain/checkout";
import { cloneSource, expandHome } from "@fleetfrog/protocol/domain/cloneDestination";
import { machineLabel } from "@fleetfrog/protocol/domain/fleet";
import { githubClone } from "@fleetfrog/protocol/domain/github";
import { cleanPullBlocker } from "@fleetfrog/protocol/domain/pullEligibility";
import { repositoryKey as keyOfRepository } from "@fleetfrog/protocol/domain/repositoryIdentity";

import type { ActionRequest, TargetedRequest } from "@fleetfrog/protocol/domain/action";
import type {
  BatchKind,
  BatchScope,
  CleanupRun,
  RepositoryClone,
  TargetedRun,
} from "@fleetfrog/protocol/domain/activity";
import type { Fleet, Machine, MachineCheckout, Repository } from "@fleetfrog/protocol/domain/fleet";
import type { MachineId } from "@fleetfrog/protocol/domain/machine";
import type { TrashedCheckout } from "@fleetfrog/protocol/domain/trash";

import type { NewRun } from "../activity/activityStore.ts";

type PlannedRun = Omit<NewRun, "id"> &
  Pick<TargetedRun, "guard"> & { readonly cleanup?: CleanupRun };

function labels(machine: Machine, repository: Repository) {
  return {
    machineId: machine.id,
    machineName: machineLabel(machine),
    repositoryKey: repository.key,
    repositoryName: repository.label,
  };
}

export interface BatchPlan {
  readonly kind: BatchKind;
  readonly scope: BatchScope;
  readonly runs: ReadonlyArray<PlannedRun>;
}

type Target = { readonly repository: Repository; readonly entry: MachineCheckout };

const targetPlacements = {
  FastForward: "Active",
  Switch: "Active",
  Stash: "Active",
  Discard: "Active",
  DeleteBranches: "Either",
  RemoveWorktree: "Either",
  DropStashes: "Either",
  ShareArchive: "Active",
  DeleteArchive: "Either",
  RestoreArchive: "Either",
  Archive: "Active",
  Unarchive: "Archived",
  Trash: "Either",
  Delete: "Either",
  Restore: "Either",
  Purge: "Either",
} as const satisfies Record<TargetedRequest["_tag"], "Active" | "Archived" | "Either">;

type RequestTarget =
  | { readonly _tag: "Path"; readonly path: string }
  | { readonly _tag: "Trashed"; readonly id: TrashedCheckout["id"] };

function targetOf(targeted: TargetedRequest) {
  if (targeted._tag === "DeleteArchive") {
    return { _tag: "Path", path: targeted.record.originalPath } satisfies RequestTarget;
  }

  if (targeted._tag !== "Restore" && targeted._tag !== "Purge") {
    return { _tag: "Path", path: targeted.path } satisfies RequestTarget;
  }

  const { target } = targeted;

  return (
    target._tag === "Checkout"
      ? { _tag: "Trashed", id: target.id }
      : { _tag: "Path", path: target.path }
  ) satisfies RequestTarget;
}

function unavailable(request: TargetedRequest): NewRun["outcome"] {
  if (targetOf(request)._tag === "Trashed") {
    return { _tag: "Skipped", reason: { _tag: "NotInTrash" } };
  }

  if (request._tag === "RemoveWorktree") {
    return { _tag: "Skipped", reason: { _tag: "NoSuchWorktree" } };
  }

  return { _tag: "Failed", message: "The checkout is no longer available for this action." };
}

export const planBatch = Effect.fn("planBatch")(function* (
  request: BatchRequest,
  fleet: Fleet,
  source: "dashboard" | "client" = "dashboard",
) {
  const machines = new Map(fleet.machines.map((machine) => [machine.id, machine]));

  const findMachine = Effect.fnUntraced(function* (machineId: MachineId) {
    const machine = machines.get(machineId);

    if (machine === undefined) {
      return yield* new MachineNotFound({ machineId });
    }

    return machine;
  });

  const findRepository = Effect.fnUntraced(function* (repositoryKey: Repository["key"]) {
    const repository = fleet.repositories.find(({ key }) => key === repositoryKey);

    if (repository === undefined) {
      return yield* new RepositoryNotFound({ repositoryKey });
    }

    return repository;
  });

  const selectable = ({ checkout }: MachineCheckout) =>
    request._tag === "Fetch" ||
    (source === "client" && request._tag === "Pull") ||
    !checkout.unavailable;

  const allTargets = fleet.repositories.flatMap((repository) =>
    repository.checkouts.filter(selectable).map((entry) => ({ repository, entry })),
  );

  const archivedTargets = fleet.archive.flatMap((repository) =>
    repository.checkouts
      .filter(({ checkout }) => !checkout.unavailable)
      .map((entry) => ({ repository, entry })),
  );

  type Resolved = { readonly targets: ReadonlyArray<Target>; readonly scope: BatchScope };

  const resolveScope = (scope: ActionScope, kind: "Fetch" | "Pull") =>
    ActionScope.match(scope, {
      Checkout: ({ machineId, path }) =>
        Effect.gen(function* () {
          const machine = yield* findMachine(machineId);

          const selected = allTargets.find(
            ({ entry }) => entry.machineId === machineId && entry.checkout.path === path,
          );

          if (selected === undefined) {
            return yield* new NothingToRun();
          }

          const targets =
            kind === "Pull" || selected.entry.checkout.unavailable
              ? [selected]
              : allTargets.filter(
                  ({ entry, repository }) =>
                    !entry.checkout.unavailable &&
                    repository.key === selected.repository.key &&
                    entry.machineId === machineId &&
                    clonePath(entry.checkout) === clonePath(selected.entry.checkout),
                );

          return {
            targets,
            scope: {
              _tag: "Checkout",
              machineName: machineLabel(machine),
              repositoryName: selected.repository.label,
              path,
            },
          } satisfies Resolved;
        }),
      Repository: ({ repositoryKey }) =>
        findRepository(repositoryKey).pipe(
          Effect.map(
            (repository) =>
              ({
                targets: repository.checkouts
                  .filter(selectable)
                  .map((entry) => ({ repository, entry })),
                scope: { _tag: "Repository", repositoryName: repository.label },
              }) satisfies Resolved,
          ),
        ),
      Repositories: ({ groupName, repositoryKeys }) => {
        const keys = new Set(repositoryKeys);
        const repositories = fleet.repositories.filter(({ key }) => keys.has(key));

        return Effect.succeed<Resolved>({
          targets: allTargets.filter(({ repository }) => keys.has(repository.key)),
          scope: { _tag: "Group", groupName, repositories: repositories.length },
        });
      },
      Machine: ({ machineId }) =>
        findMachine(machineId).pipe(
          Effect.map(
            (machine) =>
              ({
                targets: allTargets.filter(({ entry }) => entry.machineId === machineId),
                scope: { _tag: "Machine", machineName: machineLabel(machine) },
              }) satisfies Resolved,
          ),
        ),
      All: () => Effect.succeed<Resolved>({ targets: allTargets, scope: { _tag: "All" } }),
    });

  const runFor = Effect.fnUntraced(function* (target: Target, actionRequest: ActionRequest) {
    const machine = yield* findMachine(target.entry.machineId);

    return {
      ...labels(machine, target.repository),
      path: target.entry.checkout.path,
      request: actionRequest,
      outcome: target.entry.checkout.unavailable
        ? { _tag: "Skipped", reason: { _tag: "CheckoutUnavailable" } }
        : actionBlocker(machine, actionRequest._tag),
    } satisfies PlannedRun;
  });

  type CloneDestination = Pick<RepositoryClone, "machineId" | "destination">;

  const cloneRun = Effect.fnUntraced(function* (
    repository: Repository,
    url: string | undefined,
    { machineId, destination }: CloneDestination,
  ) {
    const machine = yield* findMachine(machineId);

    if (url === undefined) {
      return yield* new NoCloneSource();
    }

    return {
      ...labels(machine, repository),
      path: expandHome(destination.trim(), machine.info.homeDirectory),
      request: { _tag: "Clone", url, destination: destination.trim() },
      outcome: actionBlocker(machine, "Clone"),
    } satisfies PlannedRun;
  });

  const candidatesFor = (targeted: TargetedRequest) =>
    ({
      Active: allTargets,
      Archived: archivedTargets,
      Either: [...allTargets, ...archivedTargets],
    })[targetPlacements[targeted._tag]];

  const trashedRepository = (item: TrashedCheckout) => {
    const key = keyOfRepository(item.identity);

    return (
      [...fleet.repositories, ...fleet.archive].find((repository) => repository.key === key) ?? {
        key,
        identity: item.identity,
        name: item.directoryName,
        label: item.directoryName,
        checkouts: [],
      }
    );
  };

  const locate = (machine: Machine, targeted: TargetedRequest) => {
    const target = targetOf(targeted);

    if (target._tag === "Trashed") {
      return Option.fromUndefinedOr(machine.trash.find(({ id }) => id === target.id)).pipe(
        Option.map((item) => ({ repository: trashedRepository(item), path: item.originalPath })),
      );
    }

    const paths =
      targeted._tag === "RemoveWorktree" ? [target.path, targeted.worktree] : [target.path];

    const candidates = candidatesFor(targeted);

    if (
      targeted._tag === "RemoveWorktree" &&
      [...fleet.repositories, ...fleet.archive].some((repository) =>
        repository.checkouts.some(
          ({ machineId, checkout }) =>
            machineId === machine.id && checkout.unavailable && paths.includes(checkout.path),
        ),
      )
    ) {
      return Option.none<{ repository: Repository; path: string }>();
    }

    const found = paths
      .map((path) =>
        candidates.find(
          ({ entry }) => entry.machineId === machine.id && entry.checkout.path === path,
        ),
      )
      .find((candidate) => candidate !== undefined);

    return Option.fromUndefinedOr(found).pipe(
      Option.map(({ repository, entry }) => ({ repository, path: entry.checkout.path })),
    );
  };

  const targetedScope = (runs: ReadonlyArray<PlannedRun>) => {
    const [only, ...others] = runs;

    if (only === undefined) {
      return { _tag: "All" } satisfies BatchScope;
    }

    if (others.length === 0) {
      return {
        _tag: "Checkout",
        machineName: only.machineName,
        repositoryName: only.repositoryName,
        path: only.path,
      } satisfies BatchScope;
    }

    return (
      runs.every(({ machineId }) => machineId === only.machineId)
        ? { _tag: "Machine", machineName: only.machineName }
        : { _tag: "All" }
    ) satisfies BatchScope;
  };

  const cloneBatch = Effect.fnUntraced(function* (
    repository: Repository,
    url: string | undefined,
    targets: ReadonlyArray<CloneDestination>,
  ) {
    const runs = yield* Effect.forEach(targets, (target) => cloneRun(repository, url, target));

    return {
      kind: "Clone",
      scope: { _tag: "Repository", repositoryName: repository.label },
      runs,
    } satisfies BatchPlan;
  });

  const plan: BatchPlan = yield* BatchRequest.match(request, {
    CleanUp: ({ runs }) => {
      const byPath = new Map(
        allTargets.map((item) => [
          JSON.stringify([item.entry.machineId, item.entry.checkout.path]),
          item,
        ]),
      );

      const planned = runs.map((cleanup): PlannedRun => {
        const { machineId, request: action, target } = cleanup;
        const path = cleanupPath(cleanup);
        const machine = machines.get(machineId);
        const found = byPath.get(JSON.stringify([machineId, path]));
        const checkout = found?.entry.checkout;

        const matches =
          found?.repository.key === target.repositoryKey &&
          checkout?.placement._tag === "Repositories" &&
          (action._tag === "ClearRebuildable" ||
            (action._tag === "RemoveWorktree"
              ? checkout.worktree._tag === "Linked" &&
                target.buildStamp !== undefined &&
                clonePath(checkout) === action.path
              : checkout.worktree._tag === "Main"));

        const capabilities =
          machine?.connection._tag === "Online" ? machine.connection.capabilities : null;

        const outcome =
          !machine || !matches
            ? ({ _tag: "Skipped", reason: { _tag: "ChangedSinceInspection" } } as const)
            : (actionBlocker(machine, action._tag) ??
              (!capabilities?.checksCleanup ||
              (action._tag !== "Trash" && !capabilities.clearsRebuildable)
                ? ({ _tag: "Skipped", reason: { _tag: "AgentOutdated" } } as const)
                : null));

        return {
          machineId,
          machineName: machine ? machineLabel(machine) : "Removed machine",
          repositoryKey: target.repositoryKey,
          repositoryName: matches ? found.repository.label : "Missing checkout",
          path,
          request: action,
          cleanup,
          outcome,
        };
      });

      return Effect.succeed({
        kind: "CleanUp",
        scope: targetedScope(planned),
        runs: planned,
      } satisfies BatchPlan);
    },
    Fetch: ({ scope }) =>
      Effect.gen(function* () {
        const resolved = yield* resolveScope(scope, "Fetch");
        const byClone = new Map<string, Array<Target>>();

        for (const target of resolved.targets) {
          const { machineId, checkout } = target.entry;

          const key = JSON.stringify([
            machineId,
            target.repository.key,
            checkout.unavailable ? checkout.path : clonePath(checkout),
            Boolean(checkout.unavailable),
          ]);

          byClone.set(key, [...(byClone.get(key) ?? []), target]);
        }

        const runs = yield* Effect.forEach([...byClone.values()], (targets) => {
          const chosen =
            targets.find(({ entry }) => entry.checkout.worktree._tag === "Main") ?? targets[0];

          return chosen === undefined
            ? Effect.succeed([])
            : runFor(chosen, { _tag: "Fetch", path: chosen.entry.checkout.path }).pipe(
                Effect.map((run) => [run]),
              );
        });

        return { kind: "Fetch", scope: resolved.scope, runs: runs.flat() } satisfies BatchPlan;
      }),
    Pull: ({ scope, targets, cleanOnly }) =>
      Effect.gen(function* () {
        const resolved = yield* resolveScope(scope, "Pull");

        const key = (machineId: MachineId, repositoryKey: Repository["key"], path: string) =>
          JSON.stringify([machineId, repositoryKey, path]);

        const remaining = new Map(
          targets.map((target) => [
            key(target.machineId, target.repositoryKey, target.path),
            target,
          ]),
        );

        const confirmed = resolved.targets.filter(({ repository, entry }) =>
          remaining.delete(key(entry.machineId, repository.key, entry.checkout.path)),
        );

        const runs = yield* Effect.forEach(confirmed, (target) =>
          Effect.gen(function* () {
            const { checkout, machineId } = target.entry;
            const repositoryKey = target.repository.key;

            const run: PlannedRun = yield* runFor(target, {
              _tag: "Pull",
              path: checkout.path,
              repositoryKey,
            });

            if (!cleanOnly || run.outcome) {
              return run;
            }

            const machine = yield* findMachine(machineId);

            if (
              machine.connection._tag !== "Online" ||
              !machine.connection.capabilities.checksGitState
            ) {
              return {
                ...run,
                outcome: {
                  _tag: "Failed",
                  message: "Update the FleetFrog agent before pulling clean working trees.",
                },
              } satisfies PlannedRun;
            }

            const git = checkout.status._tag === "Read" ? checkout.status.git : null;

            const reason = git
              ? cleanPullBlocker(git)
              : ({ _tag: "ChangedSinceInspection" } as const);

            if (reason !== null) {
              return { ...run, outcome: { _tag: "Skipped", reason } } satisfies PlannedRun;
            }

            return {
              ...run,
              guard: {
                repositoryKey,
                branch: git?.head._tag === "Branch" ? git.head.name : null,
                commit: git?.lastCommit?.sha ?? null,
                ...(git?.head._tag === "Branch" &&
                  git.head.upstream && { upstream: git.head.upstream.name }),
                changes: { changed: [], untracked: [] },
              },
            } satisfies PlannedRun;
          }),
        );

        const skipped: PlannedRun[] = [];

        if (source === "client") {
          for (const { machineId, repositoryKey, path } of remaining.values()) {
            const machine = machines.get(machineId);
            skipped.push({
              machineId,
              machineName: machine ? machineLabel(machine) : "Removed machine",
              repositoryKey,
              repositoryName: "Missing checkout",
              path,
              request: { _tag: "Pull", repositoryKey, path },
              outcome: { _tag: "Skipped", reason: { _tag: "ChangedSinceInspection" } },
            });
          }
        }

        return {
          kind: "Pull",
          scope: resolved.scope,
          runs: [...skipped, ...runs],
        } satisfies BatchPlan;
      }),
    Clone: ({ repositoryKey, targets }) =>
      Effect.gen(function* () {
        const repository = yield* findRepository(repositoryKey);

        return yield* cloneBatch(repository, cloneSource(repository), targets);
      }),
    CloneGithub: ({ path, targets }) => {
      const { repository, url } = githubClone(path);

      return cloneBatch(repository, url, targets);
    },
    CloneRepositories: ({ groupName, clones }) =>
      Effect.gen(function* () {
        const runs = yield* Effect.forEach(
          clones,
          Effect.fnUntraced(function* (clone) {
            const repository = yield* findRepository(clone.repositoryKey);

            return yield* cloneRun(repository, cloneSource(repository), clone);
          }),
        );

        return {
          kind: "Clone",
          scope: {
            _tag: "Group",
            groupName,
            repositories: new Set(runs.map(({ repositoryKey }) => repositoryKey)).size,
          },
          runs,
        } satisfies BatchPlan;
      }),
    Targeted: ({ runs }) => {
      const kind = runs[0].request._tag;

      const planned = runs.map((run: TargetedRun): PlannedRun => {
        const { machineId, request: targeted, guard } = run;
        const machine = machines.get(machineId);

        if (machine && (targeted._tag === "RestoreArchive" || targeted._tag === "DeleteArchive")) {
          const path =
            targeted._tag === "DeleteArchive" ? targeted.record.originalPath : targeted.path;

          return {
            machineId,
            machineName: machineLabel(machine),
            repositoryKey: null,
            repositoryName: targeted.record.originalPath.split("/").at(-1) ?? path,
            path,
            request: targeted,
            outcome: actionBlocker(machine, kind),
          };
        }

        const found =
          machine === undefined ? undefined : Option.getOrUndefined(locate(machine, targeted));

        if (machine !== undefined && found !== undefined) {
          const discard =
            source === "dashboard" &&
            (targeted._tag === "Discard" ||
              (targeted._tag === "Switch" && targeted.discardChanges));

          let outcome = actionBlocker(machine, kind, requestTier(targeted));

          if (
            targeted._tag === "FastForward" &&
            !outcome &&
            found.repository.key !== targeted.repositoryKey
          ) {
            outcome = { _tag: "Skipped", reason: { _tag: "ChangedSinceInspection" } };
          }

          if (discard && !outcome && machine.connection._tag === "Online") {
            const { checksGitState, checksDiscard } = machine.connection.capabilities;

            if (!guard) {
              outcome = { _tag: "Skipped", reason: { _tag: "ChangedSinceInspection" } };
            } else if (!checksGitState || !checksDiscard) {
              outcome = {
                _tag: "Failed",
                message: "Update the FleetFrog agent on this machine before discarding changes.",
              };
            }
          }

          return {
            ...labels(machine, found.repository),
            path: targeted._tag === "RemoveWorktree" ? targeted.worktree : found.path,
            request: targeted,
            ...(discard && guard && { guard }),
            outcome,
          };
        }

        const target = targetOf(targeted);
        const trashed = target._tag === "Trashed";

        const hidden = trashed && machine?.allowsRepositories === false;

        return {
          machineId,
          machineName: machine === undefined ? "Removed machine" : machineLabel(machine),
          repositoryKey: null,
          repositoryName: trashed ? "Missing trash item" : "Missing checkout",
          path:
            targeted._tag === "RemoveWorktree"
              ? targeted.worktree
              : trashed
                ? target.id
                : target.path,
          request: targeted,
          outcome:
            machine === undefined
              ? { _tag: "Failed", message: "This machine is no longer in the fleet." }
              : ((hidden ? actionBlocker(machine, kind) : null) ?? unavailable(targeted)),
        };
      });

      return Effect.succeed({ kind, scope: targetedScope(planned), runs: planned });
    },
  });

  const { runs } = plan;

  if (!Arr.isReadonlyArrayNonEmpty(runs)) {
    return yield* new NothingToRun();
  }

  return { ...plan, runs };
});
