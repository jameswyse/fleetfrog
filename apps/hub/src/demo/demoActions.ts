import { randomUUID } from "node:crypto";

import { DateTime } from "effect";

import {
  ActionOutcome,
  ActionRequest,
  ActionResult,
  SkipReason,
} from "@fleetfrog/protocol/domain/action";
import { Placement } from "@fleetfrog/protocol/domain/checkout";
import { FolderOutcome } from "@fleetfrog/protocol/domain/fleet";
import { InspectionResult, RemoteCheck, TrashId } from "@fleetfrog/protocol/domain/trash";

import {
  branchTip,
  defaultTip,
  digest,
  emptyRepository,
  localCommitsOf,
  treesOf,
  shortSha,
  upstreamOf,
  uuidFrom,
} from "./demoWorld.ts";

import type { TrashTarget } from "@fleetfrog/protocol/domain/action";

import type { DemoWorld, SimMachine, SimRemote, SimRepository, SimTree } from "./demoWorld.ts";

interface PlannedAction {
  readonly millis: number;
  readonly progress: ReadonlyArray<string>;
  readonly outcome: ActionOutcome;
  readonly output: ReadonlyArray<string>;
  readonly apply: () => void;
}

function skip(reason: SkipReason) {
  return {
    millis: 200,
    progress: [],
    outcome: ActionOutcome.cases.Skipped.make({ reason }),
    output: [],
    apply: () => {},
  };
}

function fail(message: string, output: ReadonlyArray<string> = []) {
  return {
    millis: 400,
    progress: [],
    outcome: ActionOutcome.cases.Failed.make({ message }),
    output,
    apply: () => {},
  };
}

function succeed(
  result: ActionResult,
  options: {
    readonly millis: number;
    readonly progress?: ReadonlyArray<string>;
    readonly output?: ReadonlyArray<string>;
    readonly apply: () => void;
  },
) {
  return {
    millis: options.millis,
    progress: options.progress ?? [],
    outcome: ActionOutcome.cases.Succeeded.make({ result }),
    output: options.output ?? options.progress ?? [],
    apply: options.apply,
  };
}

function removeItem<T>(list: Array<T>, item: T) {
  const index = list.indexOf(item);

  if (index !== -1) {
    list.splice(index, 1);
  }
}

function locate(machine: SimMachine, path: string) {
  for (const repository of machine.repositories) {
    const tree = treesOf(repository).find((candidate) => candidate.path === path);

    if (tree !== undefined) {
      return { repository, tree };
    }
  }

  return null;
}

function missing(path: string) {
  return fail(`There's no repository at ${path}.`);
}

function basename(path: string) {
  return path.split("/").at(-1) ?? path;
}

function dirname(path: string) {
  return path.split("/").slice(0, -1).join("/");
}

function pathTaken(machine: SimMachine, path: string) {
  return machine.repositories.some((repository) =>
    treesOf(repository).some((tree) => tree.path === path),
  );
}

function remoteLabel(remote: SimRemote) {
  return remote.originUrl ?? "origin";
}

function fetchLines(repository: SimRepository) {
  const { remote } = repository;
  const before = remote.history[repository.fetched - 1];
  const after = remote.history.at(-1);
  const branch = remote.spec.defaultBranch;

  return [
    `From ${remoteLabel(remote)}`,
    ...(before === undefined || after === undefined || before === after
      ? []
      : [`   ${shortSha(before.sha)}..${shortSha(after.sha)}  ${branch} -> origin/${branch}`]),
  ];
}

function changeCount(tree: SimTree) {
  return tree.changed.length + tree.untracked.length;
}

function fingerprintOf(repository: SimRepository) {
  return digest(
    JSON.stringify({
      trees: treesOf(repository).map((tree) => [tree.path, tree.head, changeCount(tree)]),
      branches: repository.branches.map((branch) => [branch.name, branch.ahead, branch.upstream]),
      stashes: repository.stashes.length,
      trashed: [repository.deletedBranches.length, repository.droppedStashes.length],
      unpushed: repository.unpushed.length,
      local: repository.local,
    }),
  );
}

function worktreeFingerprintOf(tree: SimTree) {
  return digest(JSON.stringify([tree.path, tree.head, changeCount(tree)]));
}

function unpushedBranches(repository: SimRepository) {
  const { defaultBranch } = repository.remote.spec;

  return [
    ...(repository.unpushed.length === 0
      ? []
      : [{ name: defaultBranch, commits: repository.unpushed.length }]),
    ...repository.branches.flatMap((branch) => {
      const commits = localCommitsOf(branch);

      return commits === 0 ? [] : [{ name: branch.name, commits }];
    }),
  ];
}

function hasUniqueWork(repository: SimRepository) {
  return (
    unpushedBranches(repository).length > 0 ||
    repository.stashes.length > 0 ||
    treesOf(repository).some((tree) => changeCount(tree) > 0) ||
    repository.remote.originUrl === null
  );
}

function cachesOf(repository: SimRepository) {
  return [{ path: "node_modules/", sizeBytes: Math.round(repository.sizeBytes * 0.62) }];
}

function ignoredOf(repository: SimRepository) {
  return repository.remote.spec.root === "work" ? [{ path: ".env.local", sizeBytes: 412 }] : [];
}

const namesOf = (items: ReadonlyArray<string>) => ({ items, total: items.length });

const changesOf = ({ changed, untracked }: SimTree) => ({
  changed: namesOf(changed.map(({ path }) => path)),
  untracked: namesOf(untracked),
});

const share = uuidFrom("demo-archive");
const archived = new Map<string, SimRepository>();

function copyRepository(repo: SimRepository): SimRepository {
  return {
    ...repo,
    main: { ...repo.main, changed: [...repo.main.changed], untracked: [...repo.main.untracked] },
    linked: [],
    branches: repo.branches.map((branch) => ({ ...branch })),
    stashes: [...repo.stashes],
    deletedBranches: [...repo.deletedBranches],
    droppedStashes: [...repo.droppedStashes],
    unpushed: [...repo.unpushed],
  };
}

export function inspectArchive(machine: SimMachine, path: string) {
  if (!path) {
    return { _tag: "SharedArchive", share, review: null } as const;
  }

  const found = locate(machine, path);

  if (!found) {
    return InspectionResult.cases.Failed.make({ message: "Choose an available checkout." });
  }

  const { repository } = found;

  if (repository.linked.length) {
    return InspectionResult.cases.Failed.make({
      message: "Remove linked worktrees before archiving.",
    });
  }

  const beforeBytes = repository.sizeBytes;

  return {
    _tag: "SharedArchive",
    share,
    review: {
      beforeBytes,
      keptBytes: Math.floor(beforeBytes * 0.14),
      files: 342,
      excluded: ["dist", "node_modules"],
      kept: [".env.local", "notes.md"],
      fingerprint: digest(path, fingerprintOf(repository)).padEnd(64, "0"),
    },
  } as const;
}

export function inspect(
  machine: SimMachine,
  request: { readonly path: string; readonly worktree: string | null },
): InspectionResult {
  const found = locate(machine, request.path);

  if (found === null) {
    return InspectionResult.cases.Failed.make({
      message: `There's no repository at ${request.path}.`,
    });
  }

  const { repository } = found;

  if (request.worktree !== null) {
    const tree = repository.linked.find(({ path }) => path === request.worktree);

    if (tree === undefined) {
      return InspectionResult.cases.Failed.make({ message: "That worktree no longer exists." });
    }

    const ignored = ignoredOf(repository);

    return InspectionResult.cases.WorktreeInspected.make({
      inspection: {
        ...(ignored.length && { ignoredStamp: digest(tree.path, "ignored") }),
        fingerprint: worktreeFingerprintOf(tree),
        path: tree.path,
        missing: null,
        branch: tree.head,
        sha: branchTip(repository, tree.head)?.sha ?? null,
        locked: null,
        changedFiles: tree.changed.length,
        untrackedFiles: tree.untracked.length,
        unreachableCommits: 0,
        nestedRepository: null,
        ignored: { items: ignored, total: ignored.length },
        caches: cachesOf(repository),
        names: changesOf(tree),
      },
    });
  }

  const { main } = repository;
  const ignored = ignoredOf(repository);
  const unpushed = unpushedBranches(repository);

  return InspectionResult.cases.Inspected.make({
    inspection: {
      fingerprint: fingerprintOf(repository),
      sizeBytes: repository.sizeBytes,
      remote:
        repository.remote.originUrl === null
          ? RemoteCheck.cases.NoRemote.make({})
          : RemoteCheck.cases.Fetched.make({}),
      unpushedBranches: unpushed,
      unpushedCommits: unpushed.reduce((sum, { commits }) => sum + commits, 0),
      unpushedTags: 0,
      operation: main.operation,
      submodules: 0,
      stashes: repository.stashes.length,
      changedFiles: main.changed.length,
      untrackedFiles: main.untracked.length,
      ignored: { items: ignored, total: ignored.length },
      caches: cachesOf(repository),
      linkedWorktrees: repository.linked.length,
      brokenWorktrees: 0,
      deletionProblem: null,
      names: {
        commits: unpushed.reduce((sum, { commits }) => sum + commits, 0),
        ...changesOf(main),
        stashes: namesOf(repository.stashes.map(({ message }) => message)),
        unpushedTags: namesOf([]),
        commitsOnNoBranch: namesOf([]),
        deletedBranches: namesOf(repository.deletedBranches.map(({ record }) => record.name)),
        droppedStashes: namesOf(repository.droppedStashes.map(({ record }) => record.message)),
      },
    },
  });
}

function remoteForUrl(world: DemoWorld, url: string) {
  return [...world.remotes.values()].find((remote) => remote.originUrl === url) ?? null;
}

function plannedMoves(repository: SimRepository, folder: string) {
  return treesOf(repository).map((tree) => ({
    tree,
    from: tree.path,
    to: `${folder}/${basename(tree.path)}`,
  }));
}

function linkedMoves(moves: ReturnType<typeof plannedMoves>) {
  return moves.slice(1).map(({ from, to }) => ({ from, to }));
}

function planTrashTarget(machine: SimMachine, target: TrashTarget, mode: "Restore" | "Purge") {
  if (target._tag === "Checkout") {
    const entry = machine.trash.find(({ item }) => item.id === target.id);

    if (entry === undefined) {
      return skip(SkipReason.cases.NotInTrash.make({}));
    }

    const remove = () => {
      removeItem(machine.trash, entry);
    };

    if (mode === "Purge") {
      return succeed(ActionResult.cases.Purged.make({}), { millis: 600, apply: remove });
    }

    if (pathTaken(machine, entry.item.originalPath)) {
      return skip(SkipReason.cases.DestinationTaken.make({ path: entry.item.originalPath }));
    }

    return succeed(
      ActionResult.cases.Restored.make({ path: entry.item.originalPath, branch: null }),
      {
        millis: 900,
        apply: () => {
          remove();
          entry.repository.main.path = entry.item.originalPath;
          machine.repositories.push(entry.repository);
        },
      },
    );
  }

  const found = locate(machine, target.path);

  if (found === null) {
    return missing(target.path);
  }

  const { repository } = found;

  if (target._tag === "Branch") {
    const deleted = repository.deletedBranches.find(({ record }) => record.ref === target.ref);

    if (deleted === undefined) {
      return skip(SkipReason.cases.NotInTrash.make({}));
    }

    const remove = () => {
      removeItem(repository.deletedBranches, deleted);
    };

    if (mode === "Purge") {
      return succeed(ActionResult.cases.Purged.make({}), { millis: 300, apply: remove });
    }

    if (repository.branches.some(({ name }) => name === deleted.branch.name)) {
      return skip(SkipReason.cases.BranchExists.make({ branch: deleted.branch.name }));
    }

    return succeed(ActionResult.cases.Restored.make({ path: null, branch: deleted.branch.name }), {
      millis: 300,
      apply: () => {
        remove();
        repository.branches.push(deleted.branch);
      },
    });
  }

  const dropped = repository.droppedStashes.find(({ record }) => record.ref === target.ref);

  if (dropped === undefined) {
    return skip(SkipReason.cases.NotInTrash.make({}));
  }

  const remove = () => {
    removeItem(repository.droppedStashes, dropped);
  };

  if (mode === "Purge") {
    return succeed(ActionResult.cases.Purged.make({}), { millis: 300, apply: remove });
  }

  return succeed(ActionResult.cases.Restored.make({ path: null, branch: null }), {
    millis: 300,
    apply: () => {
      remove();
      repository.stashes.unshift(dropped.stash);
    },
  });
}

export function planAction(options: {
  readonly world: DemoWorld;
  readonly machine: SimMachine;
  readonly request: ActionRequest;
  readonly now: DateTime.Utc;
}): PlannedAction {
  const { world, machine, request, now } = options;

  function trashBranch(repository: SimRepository, branch: SimRepository["branches"][number]) {
    const tip = branch.commits[0];

    removeItem(repository.branches, branch);
    repository.deletedBranches.unshift({
      record: {
        name: branch.name,
        ref: `refs/fleetfrog/deleted/${DateTime.toEpochMillis(now)}/${branch.name}`,
        sha: tip?.sha ?? "",
        subject: tip?.subject ?? "",
        deletedAt: now,
      },
      branch,
    });
  }

  return ActionRequest.match(request, {
    Fetch: ({ path }) => {
      const found = locate(machine, path);

      if (found === null) {
        return missing(path);
      }

      const { repository } = found;

      if (repository.remote.originUrl === null) {
        return fail("The repository has no remote to fetch from.", [
          "fatal: 'origin' does not appear to be a git repository",
        ]);
      }

      return succeed(ActionResult.cases.Fetched.make({}), {
        millis: 1100,
        progress: fetchLines(repository),
        apply: () => {
          repository.fetched = repository.remote.history.length;
          repository.lastFetchedAt = now;
        },
      });
    },
    Pull: ({ path }) => {
      const found = locate(machine, path);

      if (found === null) {
        return missing(path);
      }

      const { repository, tree } = found;
      const upstream = upstreamOf(repository, tree.head);

      if (tree.operation !== null) {
        return skip(SkipReason.cases.OperationInProgress.make({ operation: tree.operation }));
      }

      if (upstream === null) {
        return skip(SkipReason.cases.NoUpstream.make({}));
      }

      if (upstream.gone) {
        return skip(SkipReason.cases.UpstreamGone.make({}));
      }

      if (tree.changed.length > 0) {
        return skip(SkipReason.cases.UncommittedChanges.make({ files: tree.changed.length }));
      }

      if (upstream.ahead > 0) {
        return skip(SkipReason.cases.UnpushedCommits.make({ commits: upstream.ahead }));
      }

      const onDefault = tree.head === repository.remote.spec.defaultBranch;
      const branch = repository.branches.find(({ name }) => name === tree.head);

      const commits = onDefault
        ? repository.remote.history.length - repository.local
        : (branch?.behind ?? 0);

      const before = branchTip(repository, tree.head);
      const after = onDefault ? repository.remote.history.at(-1) : before;

      const progress = [
        ...fetchLines(repository),
        ...(commits === 0 || before === null || after === undefined || after === null
          ? ["Already up to date."]
          : [
              `Updating ${shortSha(before.sha)}..${shortSha(after.sha)}`,
              "Fast-forward",
              ` ${commits * 3} files changed, ${commits * 41} insertions(+), ${commits * 17} deletions(-)`,
            ]),
      ];

      return succeed(
        commits === 0
          ? ActionResult.cases.UpToDate.make({})
          : ActionResult.cases.FastForwarded.make({ commits }),
        {
          millis: 1600,
          progress,
          apply: () => {
            repository.fetched = repository.remote.history.length;
            repository.lastFetchedAt = now;

            if (onDefault) {
              repository.local = repository.remote.history.length;
            } else if (branch !== undefined) {
              branch.behind = 0;
            }
          },
        },
      );
    },
    FastForward: ({ path, branch: expected, upstream: reviewedUpstream }) => {
      const found = locate(machine, path);

      if (found === null) {
        return missing(path);
      }

      const { repository } = found;
      const branch = repository.branches.find(({ name }) => name === expected.name);
      const upstream = upstreamOf(repository, expected.name);

      if (treesOf(repository).some(({ head }) => head === expected.name)) {
        return skip(SkipReason.cases.BranchCheckedOut.make({ branch: expected.name }));
      }

      if (
        !branch ||
        branchTip(repository, expected.name)?.sha !== expected.sha ||
        upstream?.name !== reviewedUpstream ||
        upstream.gone ||
        upstream.ahead > 0
      ) {
        return skip(SkipReason.cases.ChangedSinceInspection.make({}));
      }

      return succeed(
        upstream.behind === 0
          ? ActionResult.cases.UpToDate.make({})
          : ActionResult.cases.FastForwarded.make({ commits: upstream.behind }),
        {
          millis: 500,
          apply: () => {
            branch.behind = 0;
          },
        },
      );
    },
    Clone: ({ url, destination }) => {
      const remote = remoteForUrl(world, url);

      if (remote === null) {
        return fail("Demo machines can only clone the demo's repositories.");
      }

      if (pathTaken(machine, destination)) {
        return skip(SkipReason.cases.DestinationTaken.make({ path: destination }));
      }

      const objects = 1200 + (Number.parseInt(digest(url).slice(0, 4), 16) % 40000);

      return succeed(ActionResult.cases.Cloned.make({}), {
        millis: 2600,
        progress: [
          `Cloning into '${destination}'...`,
          `remote: Enumerating objects: ${objects}, done.`,
          `Receiving objects: 100% (${objects}/${objects}), done.`,
          `Resolving deltas: 100% (${Math.round(objects * 0.6)}/${Math.round(objects * 0.6)}), done.`,
        ],
        apply: () => {
          machine.repositories.push(emptyRepository({ remote, path: destination, now }));
        },
      });
    },
    Switch: ({ path, branch, stashChanges, discardChanges }) => {
      const found = locate(machine, path);

      if (found === null) {
        return missing(path);
      }

      const { repository, tree } = found;

      if (tree.head === branch) {
        return skip(SkipReason.cases.AlreadyOnBranch.make({}));
      }

      if (branchTip(repository, branch) === null) {
        return skip(SkipReason.cases.NoSuchBranch.make({}));
      }

      if (treesOf(repository).some((other) => other !== tree && other.head === branch)) {
        return skip(SkipReason.cases.BranchInUse.make({}));
      }

      if (tree.operation !== null) {
        return skip(SkipReason.cases.OperationInProgress.make({ operation: tree.operation }));
      }

      const files = tree.changed.length;

      if (files > 0 && !stashChanges && !discardChanges) {
        return skip(SkipReason.cases.UncommittedChanges.make({ files }));
      }

      const stashedFiles = stashChanges && !discardChanges ? files : 0;
      const discardedFiles = discardChanges ? files : 0;
      const from = tree.head;

      return succeed(
        ActionResult.cases.Switched.make({ branch, stashedFiles, savedCommits: 0, discardedFiles }),
        {
          millis: 700,
          progress: [
            ...(stashedFiles > 0
              ? [
                  `Saved working directory and index state On ${from}: before switching to ${branch}`,
                ]
              : []),
            `Switched to branch '${branch}'`,
          ],
          apply: () => {
            if (stashedFiles > 0) {
              repository.stashes.unshift({
                createdAt: now,
                message: `On ${from}: before switching to ${branch}`,
                sha: digest(tree.path, "stash", String(DateTime.toEpochMillis(now))),
              });
            }

            if (stashedFiles > 0 || discardedFiles > 0) {
              tree.changed = [];
            }

            tree.head = branch;
          },
        },
      );
    },
    Stash: ({ path }) => {
      const found = locate(machine, path);

      if (found === null) {
        return missing(path);
      }

      const { repository, tree } = found;
      const files = changeCount(tree);

      if (files === 0) {
        return skip(SkipReason.cases.NothingToStash.make({}));
      }

      const tip = branchTip(repository, tree.head);
      const message = `WIP on ${tree.head}: ${tip === null ? "" : `${shortSha(tip.sha)} ${tip.subject}`}`;

      return succeed(ActionResult.cases.Stashed.make({ files }), {
        millis: 600,
        progress: [`Saved working directory and index state ${message}`],
        apply: () => {
          repository.stashes.unshift({
            createdAt: now,
            message,
            sha: digest(tree.path, "stash", String(DateTime.toEpochMillis(now))),
          });
          tree.changed = [];
          tree.untracked = [];
        },
      });
    },
    Discard: ({ path }) => {
      const found = locate(machine, path);

      if (found === null) {
        return missing(path);
      }

      const { tree } = found;
      const files = changeCount(tree);

      if (files === 0) {
        return skip(SkipReason.cases.NoChanges.make({}));
      }

      return succeed(ActionResult.cases.Discarded.make({ files }), {
        millis: 500,
        apply: () => {
          tree.changed = [];
          tree.untracked = [];
          tree.operation = null;
        },
      });
    },
    DeleteBranches: ({ path, branches }) => {
      const found = locate(machine, path);

      if (found === null) {
        return missing(path);
      }

      const { repository } = found;
      const { defaultBranch } = repository.remote.spec;
      const skipped: Array<{ branch: string; reason: SkipReason }> = [];
      const doomed = new Set<string>();

      for (const { name, sha } of branches) {
        const existing = repository.branches.find((branch) => branch.name === name);

        if (name === defaultBranch) {
          skipped.push({
            branch: name,
            reason: SkipReason.cases.DefaultBranch.make({ branch: name }),
          });
        } else if (treesOf(repository).some((tree) => tree.head === name)) {
          skipped.push({
            branch: name,
            reason: SkipReason.cases.BranchCheckedOut.make({ branch: name }),
          });
        } else if (existing === undefined) {
          skipped.push({ branch: name, reason: SkipReason.cases.NoSuchBranch.make({}) });
        } else if (existing.commits[0]?.sha !== sha) {
          skipped.push({
            branch: name,
            reason: SkipReason.cases.BranchChanged.make({ branch: name }),
          });
        } else {
          doomed.add(name);
        }
      }

      return succeed(ActionResult.cases.BranchesDeleted.make({ branches: doomed.size, skipped }), {
        millis: 500,
        progress: [...doomed].map((name) => `Deleted branch ${name}`),
        apply: () => {
          for (const branch of repository.branches.filter(({ name }) => doomed.has(name))) {
            trashBranch(repository, branch);
          }
        },
      });
    },
    RemoveWorktree: ({ path, worktree, fingerprint, discardChanges, deleteBranch }) => {
      const found = locate(machine, path);

      if (found === null) {
        return missing(path);
      }

      const { repository } = found;
      const tree = repository.linked.find((candidate) => candidate.path === worktree);

      if (tree === undefined) {
        return skip(SkipReason.cases.NoSuchWorktree.make({}));
      }

      const branch = repository.branches.find((candidate) => candidate.name === tree.head);

      if (
        deleteBranch !== null &&
        (deleteBranch.name !== tree.head || branch?.commits[0]?.sha !== deleteBranch.sha)
      ) {
        return skip(SkipReason.cases.ChangedSinceInspection.make({}));
      }

      if (fingerprint !== worktreeFingerprintOf(tree)) {
        return skip(SkipReason.cases.ChangedSinceInspection.make({}));
      }

      const files = changeCount(tree);

      return succeed(
        ActionResult.cases.WorktreeRemoved.make({
          branchDeleted: deleteBranch !== null,
          stashedFiles: discardChanges ? 0 : files,
          discardedFiles: discardChanges ? files : 0,
          savedCommits: 0,
          deletedIgnored: ignoredOf(repository).length,
        }),
        {
          millis: 900,
          apply: () => {
            removeItem(repository.linked, tree);

            if (files > 0 && !discardChanges) {
              repository.stashes.unshift({
                createdAt: now,
                message: `On ${tree.head}: Removed worktree`,
                sha: digest(tree.path, "stash", String(DateTime.toEpochMillis(now))),
              });
            }

            if (deleteBranch !== null && branch !== undefined) {
              trashBranch(repository, branch);
            }
          },
        },
      );
    },
    DropStashes: ({ path, stashes }) => {
      const found = locate(machine, path);

      if (found === null) {
        return missing(path);
      }

      const { repository } = found;
      const shas = new Set(stashes.map(({ sha }) => sha));
      const dropping = repository.stashes.filter(({ sha }) => shas.has(sha));

      return succeed(
        ActionResult.cases.StashesDropped.make({
          stashes: dropping.length,
          missing: stashes.length - dropping.length,
        }),
        {
          millis: 400,
          apply: () => {
            for (const stash of dropping) {
              removeItem(repository.stashes, stash);
              repository.droppedStashes.unshift({
                record: {
                  ref: `refs/fleetfrog/stashes/${DateTime.toEpochMillis(now)}/${repository.droppedStashes.length}`,
                  sha: stash.sha,
                  message: stash.message,
                  droppedAt: now,
                },
                stash,
              });
            }
          },
        },
      );
    },
    ShareArchive: ({ path, fingerprint }) => {
      const found = locate(machine, path);
      const result = inspectArchive(machine, path);

      if (
        !found ||
        result._tag !== "SharedArchive" ||
        !result.review ||
        result.review.fingerprint !== fingerprint
      ) {
        return skip(SkipReason.cases.ChangedSinceInspection.make({}));
      }

      const { repository } = found;

      const trash = planAction({
        ...options,
        request: {
          _tag: "Trash",
          path,
          fingerprint: fingerprintOf(repository),
          removeCaches: false,
        },
      });

      if (trash.outcome._tag !== "Succeeded") {
        return trash;
      }

      const id = randomUUID();

      return succeed(
        ActionResult.cases.SharedArchived.make({
          record: {
            id,
            share,
            originalPath: path,
            archivedAt: now,
            review: result.review,
            filesHash: fingerprint,
            bundleHash: fingerprint,
            storedBytes: result.review.keptBytes * 2,
          },
        }),
        {
          millis: 1200,
          apply: () => {
            archived.set(id, copyRepository(repository));
            trash.apply();
          },
        },
      );
    },

    DeleteArchive: ({ record }) =>
      succeed(ActionResult.cases.ArchiveDeleted.make({ alreadyGone: !archived.has(record.id) }), {
        millis: 300,
        apply: () => {
          archived.delete(record.id);
        },
      }),
    RestoreArchive: ({ path, record }) => {
      const saved = archived.get(record.id);

      if (!saved) {
        return missing(record.originalPath);
      }

      if (pathTaken(machine, path)) {
        return skip(SkipReason.cases.DestinationTaken.make({ path }));
      }

      return succeed(ActionResult.cases.Unarchived.make({ path, worktrees: [] }), {
        millis: 800,
        apply: () => {
          const copy = copyRepository(saved);
          copy.main.path = path;
          machine.repositories.push(copy);
        },
      });
    },
    Archive: ({ path }) => {
      const found = locate(machine, path);

      if (found === null) {
        return missing(path);
      }

      const { repository } = found;
      const folder = machine.archiveFolder;

      if (folder === null) {
        return skip(SkipReason.cases.NoArchiveFolder.make({}));
      }

      if (repository.main !== found.tree) {
        return skip(SkipReason.cases.IsWorktree.make({}));
      }

      const destination = `${folder}/${basename(path)}`;

      if (pathTaken(machine, destination)) {
        return skip(SkipReason.cases.DestinationTaken.make({ path: destination }));
      }

      const moves = plannedMoves(repository, folder);

      return succeed(
        ActionResult.cases.Archived.make({ path: destination, worktrees: linkedMoves(moves) }),
        {
          millis: 800,
          apply: () => {
            for (const { tree, to } of moves) {
              tree.path = to;
            }

            repository.placement = Placement.cases.Archive.make({
              originalPath: path,
              archivedAt: now,
            });
          },
        },
      );
    },
    Unarchive: ({ path }) => {
      const found = locate(machine, path);

      if (found === null) {
        return missing(path);
      }

      const { repository } = found;

      const destination =
        repository.placement._tag === "Archive" && repository.placement.originalPath !== null
          ? repository.placement.originalPath
          : `${machine.spec.roots.repositories}/${basename(path)}`;

      if (pathTaken(machine, destination)) {
        return skip(SkipReason.cases.DestinationTaken.make({ path: destination }));
      }

      const moves = plannedMoves(repository, dirname(destination));

      return succeed(
        ActionResult.cases.Unarchived.make({ path: destination, worktrees: linkedMoves(moves) }),
        {
          millis: 800,
          apply: () => {
            for (const { tree, to } of moves) {
              tree.path = to;
            }

            repository.placement = Placement.cases.Repositories.make({});
          },
        },
      );
    },
    ClearRebuildable: ({ path }) => {
      const found = locate(machine, path);

      if (!found) {
        return missing(path);
      }

      return succeed(ActionResult.cases.RebuildableCleared.make({}), {
        millis: 600,
        apply: () => {
          found.tree.cleared = true;
        },
      });
    },
    Trash: ({ path, fingerprint, removeCaches }) => {
      const found = locate(machine, path);

      if (found === null) {
        return missing(path);
      }

      const { repository, tree } = found;

      if (repository.main !== tree) {
        return skip(SkipReason.cases.IsWorktree.make({}));
      }

      if (fingerprint !== fingerprintOf(repository)) {
        return skip(SkipReason.cases.ChangedSinceInspection.make({}));
      }

      if (repository.linked.length > 0) {
        return skip(SkipReason.cases.HasWorktrees.make({ count: repository.linked.length }));
      }

      return succeed(
        ActionResult.cases.Trashed.make({ freedBytes: removeCaches ? repository.sizeBytes : 0 }),
        {
          millis: 1200,
          apply: () => {
            removeItem(machine.repositories, repository);
            machine.trash.unshift({
              item: {
                id: TrashId.make(
                  uuidFrom(machine.spec.key, path, String(DateTime.toEpochMillis(now))),
                ),
                originalPath: path,
                identity: repository.remote.identity,
                directoryName: basename(path),
                branch: tree.head,
                lastCommit: branchTip(repository, tree.head) ?? defaultTip(repository),
                trashedAt: now,
                sizeBytes: repository.sizeBytes,
                worktrees: [],
              },
              repository,
            });
          },
        },
      );
    },
    Delete: ({ path, fingerprint, discardUniqueWork }) => {
      const found = locate(machine, path);

      if (found === null) {
        return missing(path);
      }

      const { repository, tree } = found;

      if (repository.main !== tree) {
        return skip(SkipReason.cases.IsWorktree.make({}));
      }

      if (fingerprint !== fingerprintOf(repository)) {
        return skip(SkipReason.cases.ChangedSinceInspection.make({}));
      }

      if (hasUniqueWork(repository) && !discardUniqueWork) {
        return skip(SkipReason.cases.UniqueWork.make({}));
      }

      return succeed(ActionResult.cases.Deleted.make({}), {
        millis: 1000,
        apply: () => {
          removeItem(machine.repositories, repository);
        },
      });
    },
    Restore: ({ target }) => planTrashTarget(machine, target, "Restore"),
    Purge: ({ target }) => planTrashTarget(machine, target, "Purge"),
  });
}

export function createFolder(machine: SimMachine, path: string): FolderOutcome {
  return pathTaken(machine, path)
    ? FolderOutcome.cases.AlreadyThere.make({})
    : FolderOutcome.cases.Created.make({});
}
