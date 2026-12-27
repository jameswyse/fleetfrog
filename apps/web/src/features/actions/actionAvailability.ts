import { actionBlocker } from "@fleetfrog/protocol/domain/actionAvailability";
import { validateCloneDestination } from "@fleetfrog/protocol/domain/cloneDestination";
import { cleanPullBlocker, pullBlocker } from "@fleetfrog/protocol/domain/pullEligibility";
import { discardBlocker, stashBlocker } from "@fleetfrog/protocol/domain/stashEligibility";
import { switchBlocker } from "@fleetfrog/protocol/domain/switchEligibility";

import { describeOutcome, describeSkip } from "./actionCopy.ts";

import type { ActionKind, SkipReason } from "@fleetfrog/protocol/domain/action";
import type { ActionScope } from "@fleetfrog/protocol/domain/activity";
import type { Checkout, GitStatus } from "@fleetfrog/protocol/domain/checkout";
import type { Machine, Repository } from "@fleetfrog/protocol/domain/fleet";

import type { RepositoryFleet } from "../repositories/repositoryFleet.ts";

export function machineBlocker(machine: Machine, kind: ActionKind): string | null {
  const blocker = actionBlocker(machine, kind);

  if (blocker === null) {
    return null;
  }

  const { summary, detail } = describeOutcome(blocker);

  return detail ?? summary;
}

export function cloneBlocker(machine: Machine): string | null {
  return (
    machineBlocker(machine, "Clone") ??
    (machine.discoveryRoots.length === 0 ? "No repository folders set" : null)
  );
}

function checkoutSkipReason(
  machine: Machine,
  checkout: Checkout,
  kind: ActionKind,
  blocker: (git: GitStatus) => SkipReason | null,
) {
  if (checkout.unavailable) {
    return "Unavailable";
  }

  const blocked = machineBlocker(machine, kind);

  if (blocked !== null) {
    return blocked;
  }

  if (checkout.status._tag === "Failed") {
    return null;
  }

  const reason = blocker(checkout.status.git);

  return reason === null ? null : describeSkip(reason);
}

export function pullSkipReason(machine: Machine, checkout: Checkout): string | null {
  return checkoutSkipReason(machine, checkout, "Pull", pullBlocker);
}

function cleanPullSkipReason(machine: Machine, checkout: Checkout) {
  const blocked = checkoutSkipReason(machine, checkout, "Pull", cleanPullBlocker);

  if (blocked !== null) {
    return blocked;
  }

  if (checkout.status._tag === "Failed") {
    return "Git status unavailable";
  }

  if (machine.connection._tag === "Online" && !machine.connection.capabilities.checksGitState) {
    return "Update the FleetFrog agent before pulling clean working trees";
  }

  return null;
}

export function stashSkipReason(machine: Machine, checkout: Checkout): string | null {
  return checkoutSkipReason(machine, checkout, "Stash", stashBlocker);
}

export function discardSkipReason(machine: Machine, checkout: Checkout): string | null {
  return checkoutSkipReason(machine, checkout, "Discard", discardBlocker);
}

export function switchSkipReason(
  machine: Machine,
  checkout: Checkout,
  branch: string,
): string | null {
  return checkoutSkipReason(machine, checkout, "Switch", (git) => switchBlocker(git, branch));
}

type PullScope = Exclude<ActionScope, { _tag: "Checkout" }>;

function inScope(repository: Repository, scope: PullScope) {
  if (scope._tag === "Repository") {
    return repository.key === scope.repositoryKey;
  }

  return scope._tag !== "Repositories" || scope.repositoryKeys.includes(repository.key);
}

export function pullTargets(
  fleet: Pick<RepositoryFleet, "repositories"> & { readonly machines: ReadonlyArray<Machine> },
  scope: PullScope,
  { cleanOnly = false } = {},
) {
  const machines = new Map(fleet.machines.map((machine) => [machine.id, machine]));

  return fleet.repositories
    .filter((repository) => inScope(repository, scope))
    .flatMap((repository) =>
      repository.checkouts
        .filter(({ machineId }) => scope._tag !== "Machine" || machineId === scope.machineId)
        .flatMap(({ machineId, checkout }) => {
          const machine = machines.get(machineId);

          return machine === undefined
            ? []
            : [
                {
                  repository,
                  machine,
                  checkout,
                  skip: cleanOnly
                    ? cleanPullSkipReason(machine, checkout)
                    : pullSkipReason(machine, checkout),
                },
              ];
        }),
    );
}

export function canFetch(fleet: RepositoryFleet, repositories: ReadonlyArray<Repository>): boolean {
  const machines = new Map(fleet.machines.map((machine) => [machine.id, machine]));

  return repositories.some(({ checkouts }) =>
    checkouts.some(({ machineId, checkout }) => {
      const machine = machines.get(machineId);

      return (
        !checkout.unavailable && machine !== undefined && machineBlocker(machine, "Fetch") === null
      );
    }),
  );
}

export function canPull(fleet: RepositoryFleet, scope: PullScope): boolean {
  return pullTargets(fleet, scope).some(({ skip }) => skip === null);
}

export { checkoutPaths } from "@fleetfrog/protocol/domain/cloneDestination";

export function cloneDestinationProblem(options: Parameters<typeof validateCloneDestination>[0]) {
  const result = validateCloneDestination(options);

  return "problem" in result ? result.problem : null;
}
