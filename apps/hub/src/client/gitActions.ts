import { Array as Arr, Effect, Predicate, Schema } from "effect";

import { AskingReason } from "@fleetfrog/protocol/dashboard/approvals";
import { ActionChanged, InvalidAction } from "@fleetfrog/protocol/dashboard/clientActions";
import { ActionRequest, SkipReason, type ActionOutcome } from "@fleetfrog/protocol/domain/action";
import { actionBlocker } from "@fleetfrog/protocol/domain/actionAvailability";
import { BatchRequest, maximumBatchRuns } from "@fleetfrog/protocol/domain/activity";
import { clonePath } from "@fleetfrog/protocol/domain/checkout";
import { validateCloneDestination, cloneSource } from "@fleetfrog/protocol/domain/cloneDestination";
import { machineLabel } from "@fleetfrog/protocol/domain/fleet";
import { GithubClonePath, githubClone } from "@fleetfrog/protocol/domain/github";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import {
  cleanPullBlocker,
  parkedFastForwards,
  pullBlocker,
} from "@fleetfrog/protocol/domain/pullEligibility";
import { discardBlocker, stashBlocker } from "@fleetfrog/protocol/domain/stashEligibility";
import {
  branchesInOtherWorktrees,
  switchBlocker,
  untrackedReplacements,
} from "@fleetfrog/protocol/domain/switchEligibility";

import { revisionOf } from "./settingActions.ts";

import type { GitGuard } from "@fleetfrog/protocol/agent/rpcs";
import type { ActionScope } from "@fleetfrog/protocol/domain/activity";
import type { GitStatus } from "@fleetfrog/protocol/domain/checkout";
import type { Machine } from "@fleetfrog/protocol/domain/fleet";

import type { GitFleet } from "../catalogue/fleetFeed.ts";

const Target = Schema.NonEmptyString;
const checkoutInputs = { target: Target, machineId: MachineId, path: Schema.NonEmptyString };

export const gitInputs = {
  Pull: {
    input: Schema.Struct({
      target: Target,
      cleanOnly: Schema.optionalKey(Schema.Literal(true)),
      targets: BatchRequest.cases.Pull.fields.targets.check(Schema.isMaxLength(maximumBatchRuns)),
    }),
  },
  FastForward: {
    input: Schema.Struct({ ...checkoutInputs, branch: ActionRequest.cases.Switch.fields.branch }),
  },
  Clone: {
    input: Schema.Struct({
      target: Target,
      clones: BatchRequest.cases.CloneRepositories.fields.clones,
    }),
  },
  Switch: {
    input: Schema.Struct({
      ...checkoutInputs,
      branch: ActionRequest.cases.Switch.fields.branch,
      stashChanges: Schema.optionalKey(Schema.Boolean),
    }),
  },
  Stash: { input: Schema.Struct(checkoutInputs) },
  Discard: {
    input: Schema.Struct({
      ...checkoutInputs,
      branch: Schema.optionalKey(ActionRequest.cases.Switch.fields.branch),
      reason: Schema.optionalKey(AskingReason),
    }),
  },
};

const GitAction = Schema.TaggedUnion(gitInputs);
type GitAction = typeof GitAction.Type;
type CheckoutAction = Exclude<GitAction["_tag"], "Clone">;
export type DiscardInput = Extract<GitAction, { _tag: "Discard" }>["input"];

export const gitAreas = {
  pull: "Pull",
  "fast-forward": "FastForward",
  clone: "Clone",
  switch: "Switch",
  stash: "Stash",
  discard: "Discard",
} as const;

export const changed: ActionOutcome = {
  _tag: "Skipped",
  reason: { _tag: "ChangedSinceInspection" },
};

export const unavailable =
  "The checkout is unavailable. Reconnect the drive or check the agent can read the folder, then rescan.";

export const originConflict =
  "The worktrees report different origins. Rescan the machine before trying again.";

export function location(machineId: MachineId, path: string) {
  return JSON.stringify([machineId, path]);
}

function choiceKey(key: string, name: string) {
  return JSON.stringify([key, name]);
}

export type Identities = ReadonlyMap<string, string>;

export type Reviewed = (page: {
  readonly revision: string;
  readonly identities: Identities;
}) => Effect.Effect<Identities, ActionChanged>;

export function matchesReview(reviewed: Identities, current: Identities, key: string) {
  return reviewed.has(key) && reviewed.get(key) === current.get(key);
}

const invalid = (reason: string) => new InvalidAction({ reason });

export const reportsNoRepositories = "The agent on this machine doesn't report repos.";

export const blockedAction = (reason: string) => new InvalidAction({ reason, unavailable: true });

function machineProblem(machine: Machine, action: GitAction["_tag"]) {
  const label = machineLabel(machine);
  const blocker = actionBlocker(machine, action);

  if (blocker?._tag === "Failed" && action === "FastForward") {
    return `Update the FleetFrog agent on ${label} before fast-forwarding a parked branch.`;
  }

  if (blocker !== null) {
    return blocker._tag === "MachineOffline"
      ? `${label} is offline. Reconnect it first.`
      : `Check the Git permissions and repo settings on ${label}.`;
  }

  if (action === "FastForward") {
    return null;
  }

  if (action === "Clone") {
    return machine.discoveryRoots.length ? null : `Set a repository folder on ${label} first.`;
  }

  const checked =
    machine.connection._tag === "Online" &&
    machine.connection.capabilities.checksGitState &&
    (action !== "Discard" || machine.connection.capabilities.checksDiscard);

  return checked ? null : `Update the FleetFrog agent on ${label} before changing working files.`;
}

function discardProblem(git: GitStatus) {
  const blocker = discardBlocker(git);

  if (blocker === null) {
    return null;
  }

  if (blocker._tag === "OperationInProgress") {
    return `Finish or abort the ${blocker.operation} in this repo first.`;
  }

  return blocker._tag === "NoChanges"
    ? "There are no changes to discard."
    : "This repo has no commits to go back to.";
}

function reviewsChanges(action: CheckoutAction, git: GitStatus) {
  return (
    action === "Stash" || action === "Discard" || (action === "Switch" && git.changed.total > 0)
  );
}

function gitProblem(action: CheckoutAction, git: GitStatus, cleanOnly: boolean) {
  if (action === "Pull") {
    return cleanOnly ? cleanPullBlocker(git) : pullBlocker(git);
  }

  if (action === "FastForward") {
    return git.operation === null
      ? null
      : SkipReason.cases.OperationInProgress.make({ operation: git.operation });
  }

  if (reviewsChanges(action, git)) {
    if (
      git.changed.total !== git.changed.items.length ||
      git.untracked.total !== git.untracked.items.length
    ) {
      return `The agent reported only some of the files. Review and ${action === "Discard" ? "discard" : "stash"} them on the machine.`;
    }

    return action === "Discard" ? discardProblem(git) : stashBlocker(git);
  }

  if (git.operation !== null) {
    return SkipReason.cases.OperationInProgress.make({ operation: git.operation });
  }

  return null;
}

export function checkoutPage(
  fleet: GitFleet,
  action: CheckoutAction,
  target: string,
  { cleanOnly = false } = {},
) {
  const machines = new Map(fleet.machines.map((machine) => [machine.id, machine]));

  const identities = new Map<string, string>();

  const copies = fleet.repositories.flatMap((repository) =>
    repository.checkouts.flatMap(({ machineId, checkout }) => {
      const machine = machines.get(machineId);
      const repositoryKey = repository.key;

      if (
        !machine ||
        (target !== repositoryKey &&
          !(action === "Pull" && (target === "all" || target === machineId)))
      ) {
        return [];
      }

      const { path, status } = checkout;
      const git = status._tag === "Read" ? status.git : null;

      const statusProblem = git
        ? gitProblem(action, git, cleanOnly)
        : "Git status is unavailable. Rescan the machine first.";

      const blocked = checkout.unavailable
        ? unavailable
        : fleet.hasOriginConflict(machineId, checkout)
          ? originConflict
          : (machineProblem(machine, action) ?? statusProblem);

      const taken =
        action === "Switch" || action === "Discard" || action === "FastForward"
          ? branchesInOtherWorktrees({ repository, machineId, checkout })
          : null;

      let branches: ReadonlyArray<{
        name: string;
        commit: string | null;
        upstream?: string;
      }> | null = null;

      if (git && taken) {
        if (action === "FastForward") {
          branches = checkout.worktree._tag === "Main" ? parkedFastForwards(git, taken) : [];
        } else {
          branches = git.branches.items.flatMap(({ name, tip }) =>
            taken.has(name) || switchBlocker(git, name) ? [] : [{ name, commit: tip?.sha ?? null }],
          );
        }
      }

      const changes =
        git && reviewsChanges(action, git)
          ? { changed: git.changed.items, untracked: git.untracked.items }
          : undefined;

      const replacements = action === "Switch" && git && !blocked ? untrackedReplacements(git) : [];

      const current = {
        machineId,
        path,
        repositoryKey,
        blocked,
        ...(git && { head: git.head, commit: git.lastCommit?.sha ?? null }),
        ...(branches && { branches }),
        ...(changes && { changes }),
        ...(replacements.length > 0 && { untrackedReplacements: replacements }),
      };

      const guard: GitGuard | undefined =
        git && !blocked
          ? {
              repositoryKey,
              branch: git.head._tag === "Detached" ? null : git.head.name,
              commit: git.lastCommit?.sha ?? null,
              ...(action === "Pull" &&
                git.head._tag === "Branch" &&
                git.head.upstream && {
                  upstream: git.head.upstream.name,
                }),
              ...(changes && { changes }),
              ...(cleanOnly && { changes: { changed: [], untracked: [] } }),
            }
          : undefined;

      const key = location(machineId, path);

      const identity = revisionOf(action, [
        { ...current, branches: undefined },
        guard,
        machine.pairedAt,
        clonePath(checkout),
        checkout.originUrl,
      ]);

      identities.set(key, identity);

      if (action === "Pull") {
        identities.set(choiceKey(key, repositoryKey), identity);
      }

      for (const branch of branches ?? []) {
        identities.set(
          choiceKey(key, branch.name),
          action === "FastForward" ? revisionOf(action, [identity, branch]) : identity,
        );
      }

      return [{ current, guard, machine, checkout, label: repository.label }];
    }),
  );

  return {
    current: copies.map(({ current }) => current),
    identities,
    revision: revisionOf(action, [target, ...identities]),
    copies: new Map(
      copies.map((copy) => [location(copy.current.machineId, copy.current.path), copy]),
    ),
  };
}

type Copy =
  ReturnType<typeof checkoutPage>["copies"] extends Map<string, infer Found> ? Found : never;

export function branchProblem(
  action: CheckoutAction,
  { branches, changes }: Copy["current"],
  branch: string | undefined,
) {
  if (branch === undefined) {
    return null;
  }

  if (!branches?.some(({ name }) => name === branch)) {
    return `Choose an available local branch from the ${action.toLowerCase()} area.`;
  }

  return action === "Discard" && !changes?.changed.length
    ? "There are no tracked changes to discard. Switch without discarding instead."
    : null;
}

export function cloneSources(fleet: GitFleet) {
  return fleet.repositories.map((repository) => ({
    ...repository,
    checkouts: repository.checkouts.filter(
      ({ machineId, checkout }) =>
        !checkout.unavailable && !fleet.hasOriginConflict(machineId, checkout),
    ),
  }));
}

function knownSources(fleet: GitFleet, target: string) {
  return cloneSources(fleet)
    .filter(({ key }) => target === "all" || target === key)
    .map((repository) => {
      const url = cloneSource(repository);

      return {
        repositoryKey: repository.key,
        name: repository.label,
        url,
        blocked: !repository.checkouts.length
          ? "The source is unavailable or has conflicting origins. Rescan first."
          : !url
            ? "No clone URL is available for this repo."
            : null,
      };
    });
}

function clonePage(fleet: GitFleet, target: string) {
  const path = target.startsWith("github:") ? target.slice("github:".length) : undefined;
  const github = Schema.is(GithubClonePath)(path) ? githubClone(path) : undefined;

  const sources = github
    ? [
        {
          repositoryKey: github.repository.key,
          name: github.repository.label,
          url: github.url,
          blocked: null,
        },
      ]
    : knownSources(fleet, target);

  const identities = new Map<string, string>();

  for (const source of sources) {
    identities.set(source.repositoryKey, revisionOf("source", [source.url, source.blocked]));
  }

  const machines = fleet.machines.map((machine) => {
    const blocked = machineProblem(machine, "Clone");
    identities.set(
      machine.id,
      revisionOf("destination", [
        machine.pairedAt,
        machine.discoveryRoots,
        machine.info.homeDirectory,
        machine.archiveFolder,
        blocked,
      ]),
    );

    return {
      machineId: machine.id,
      name: machineLabel(machine),
      roots: machine.discoveryRoots,
      blocked,
    };
  });

  return {
    github,
    current: {
      repositories: sources.map(({ repositoryKey, name, blocked }) => ({
        repositoryKey,
        name,
        blocked,
      })),
      machines,
    },
    identities,
    revision: revisionOf("Clone", [target, ...identities]),
  };
}

export function readGit(
  fleet: GitFleet,
  action: GitAction["_tag"],
  target: string,
  cleanOnly?: boolean,
) {
  if (action === "Clone") {
    const { current, revision, identities } = clonePage(fleet, target);

    return current.repositories.length
      ? {
          current,
          revision,
          identities,
          help: "Give clones with repositoryKey, machineId and a new destination under a listed repo folder. Use the same target.",
        }
      : undefined;
  }

  const { current, revision, identities } = checkoutPage(fleet, action, target, {
    cleanOnly: action === "Pull" && cleanOnly,
  });

  const help = {
    Pull: "Choose one or more unblocked copies. Give each machineId, repositoryKey and path in targets.",
    FastForward:
      "Give the machineId, main checkout path and one listed branch to fast-forward to its recorded upstream. Fetch first to refresh remote branches.",
    Switch:
      "Give machineId, path and a listed local branch. Set stashChanges to true to stash tracked changes before switching. Git also stashes and replaces files listed in untrackedReplacements. Other untracked files stay in place.",
    Stash:
      "Give the machineId and path. Stash includes untracked files and leaves ignored files in place.",
    Discard:
      "Give the machineId and path to discard tracked and untracked changes. Give a listed local branch too to switch to it, which keeps untracked files unless Git replaces them with tracked files. Your person approves it on a page before anything changes. Give a short reason for them to read, without secrets.",
  };

  if (current.length === 0) {
    return undefined;
  }

  return {
    current:
      action === "FastForward"
        ? current.map(({ commit: _, branches, ...copy }) => ({
            ...copy,
            branches: branches?.map(({ name, upstream }) => ({ name, upstream })),
          }))
        : current,
    revision,
    identities,
    help: help[action],
  };
}

const planClone = Effect.fnUntraced(function* (
  fleet: GitFleet,
  { target, clones }: Extract<GitAction, { _tag: "Clone" }>["input"],
  review: Reviewed,
) {
  const page = clonePage(fleet, target);
  const reviewed = yield* review(page);

  const matches = (current: Identities, machineId: MachineId, repositoryKey: string) =>
    matchesReview(reviewed, current, machineId) && matchesReview(reviewed, current, repositoryKey);

  const destinations = new Set<string>();

  for (const { repositoryKey, machineId, destination } of clones) {
    const source = page.current.repositories.find((repo) => repo.repositoryKey === repositoryKey);
    const machine = fleet.machines.find((item) => item.id === machineId);

    if (!source || !machine) {
      return yield* invalid("Choose a repo and machine listed in the clone area.");
    }

    if (!matches(page.identities, machineId, repositoryKey)) {
      return yield* new ActionChanged();
    }

    if (destination.includes("\0") || !destination.isWellFormed()) {
      return yield* invalid("Choose a valid folder name for the clone.");
    }

    const folder = validateCloneDestination({
      destination,
      machine,
      repositories: fleet.repositories,
    });

    const blocker = machineProblem(machine, "Clone");

    if ("problem" in folder) {
      return yield* folder.unavailable
        ? blockedAction(blocker ?? folder.problem)
        : invalid(folder.problem);
    }

    if (destinations.has(location(machineId, folder.path))) {
      return yield* invalid("Choose a different destination for each clone.");
    }

    const problem = source.blocked ?? blocker;

    if (problem) {
      return yield* blockedAction(problem);
    }

    destinations.add(location(machineId, folder.path));
  }

  const [first, ...others] = clones;

  const targets = Arr.map(clones, ({ machineId, destination }) => ({ machineId, destination }));

  const request: BatchRequest = page.github
    ? { _tag: "CloneGithub", path: page.github.path, targets }
    : others.every((item) => item.repositoryKey === first.repositoryKey)
      ? { _tag: "Clone", repositoryKey: first.repositoryKey, targets }
      : { _tag: "CloneRepositories", groupName: "Selected repos", clones };

  const check = (latest: GitFleet) => {
    const { identities } = clonePage(latest, target);

    return (id: MachineId, path: string, repositoryKey: string | null) => {
      const machine = latest.machines.find((item) => item.id === id);

      if (!machine || !repositoryKey || !matches(identities, id, repositoryKey)) {
        return changed;
      }

      const destination = validateCloneDestination({
        destination: path,
        machine,
        repositories: latest.repositories,
      });

      return "problem" in destination ? changed : null;
    };
  };

  return { request, check };
});

function pullScope({
  target,
  targets: [first, ...others],
}: Extract<GitAction, { _tag: "Pull" }>["input"]): ActionScope {
  if (!others.length) {
    return { _tag: "Checkout", machineId: first.machineId, path: first.path };
  }

  if (target === "all") {
    return { _tag: "All" };
  }

  return target === first.machineId
    ? { _tag: "Machine", machineId: first.machineId }
    : { _tag: "Repository", repositoryKey: first.repositoryKey };
}

export const planGit = Effect.fnUntraced(function* (
  fleet: GitFleet,
  action: GitAction,
  review: Reviewed,
) {
  if (action._tag === "Clone") {
    return yield* planClone(fleet, action.input, review);
  }

  const { target } = action.input;
  const cleanOnly = action._tag === "Pull" && action.input.cleanOnly === true;
  const page = checkoutPage(fleet, action._tag, target, { cleanOnly });
  const reviewed = yield* review(page);

  const branch = "branch" in action.input ? action.input.branch : undefined;

  const matches = (current: Identities, key: string) =>
    matchesReview(reviewed, current, branch === undefined ? key : choiceKey(key, branch));

  const guards = new Map<string, GitGuard | null>();
  const targets = action._tag === "Pull" ? action.input.targets : [action.input];

  const selected = new Map(targets.map((item) => [location(item.machineId, item.path), item]));

  if (selected.size !== targets.length) {
    return yield* invalid("Choose each checkout once from the reviewed target.");
  }

  for (const [key, item] of selected) {
    const copy = page.copies.get(key);

    if ("repositoryKey" in item && !reviewed.has(choiceKey(key, item.repositoryKey))) {
      return yield* invalid("Choose each checkout once from the reviewed target.");
    }

    if (targets.length > 1 && !matches(page.identities, key)) {
      guards.set(key, null);
      continue;
    }

    if (!copy) {
      return yield* invalid("Choose a checkout from the reviewed target.");
    }

    if (branch !== undefined) {
      const choice = choiceKey(key, branch);

      if (!reviewed.has(choice) && !page.identities.has(choice)) {
        return yield* invalid(
          `Choose an available local branch from the ${action._tag.toLowerCase()} area.`,
        );
      }
    }

    if (!copy.guard) {
      return yield* blockedAction(
        Predicate.isString(copy.current.blocked)
          ? copy.current.blocked
          : "Choose an unblocked checkout. Check its Git status first.",
      );
    }

    if (!matches(page.identities, key)) {
      return yield* new ActionChanged();
    }

    if (action._tag === "Switch") {
      if (copy.current.changes && !action.input.stashChanges) {
        return yield* blockedAction(
          "Set stashChanges to true to stash tracked changes before switching.",
        );
      }

      if (!copy.current.changes && action.input.stashChanges) {
        return yield* invalid(
          "There are no tracked changes to stash. Switch without stashChanges.",
        );
      }
    }

    const problem = branchProblem(action._tag, copy.current, branch);

    if (problem) {
      return yield* blockedAction(problem);
    }

    guards.set(key, copy.guard);
  }

  if (![...guards.values()].some(Boolean)) {
    return yield* new ActionChanged();
  }

  const check = (latest: GitFleet) => {
    const { identities } = checkoutPage(latest, action._tag, target, { cleanOnly });

    return (id: MachineId, path: string) => {
      const key = location(id, path);
      const guard = guards.get(key);

      return guard && matches(identities, key) ? { guard } : changed;
    };
  };

  if (action._tag === "Pull") {
    const scope = pullScope(action.input);

    return {
      request: { _tag: "Pull", scope, targets: action.input.targets } satisfies BatchRequest,
      check,
    };
  }

  if (action._tag === "FastForward") {
    const { path, machineId, branch: branchName } = action.input;
    const copy = page.copies.get(location(machineId, path));
    const candidate = copy?.current.branches?.find(({ name }) => name === branchName);

    if (!copy || !candidate?.commit || !candidate.upstream) {
      return yield* new ActionChanged();
    }

    return {
      request: {
        _tag: "Targeted",
        runs: [
          {
            machineId,
            request: {
              _tag: "FastForward",
              path,
              repositoryKey: copy.current.repositoryKey,
              branch: { name: branchName, sha: candidate.commit },
              upstream: candidate.upstream,
            },
          },
        ],
      } satisfies BatchRequest,
      check: (latest: GitFleet) => {
        const { identities } = checkoutPage(latest, "FastForward", target);

        return (id: MachineId, checkoutPath: string) =>
          matches(identities, location(id, checkoutPath)) ? null : changed;
      },
    };
  }

  const { path, machineId } = action.input;

  const request =
    branch === undefined
      ? ({ _tag: action._tag === "Discard" ? "Discard" : "Stash", path } as const)
      : ({
          _tag: "Switch",
          path,
          branch,
          stashChanges: action._tag === "Switch" && action.input.stashChanges === true,
          discardChanges: action._tag === "Discard",
        } as const);

  return {
    request: { _tag: "Targeted", runs: [{ machineId, request }] } satisfies BatchRequest,
    check,
  };
});
