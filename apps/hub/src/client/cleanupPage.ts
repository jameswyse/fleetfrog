import { actionBlocker } from "@fleetfrog/protocol/domain/actionAvailability";
import { quotedPermission } from "@fleetfrog/protocol/domain/agentSettings";
import { machineLabel } from "@fleetfrog/protocol/domain/fleet";

import { revisionOf } from "./settingActions.ts";
import { turnOnRepositories } from "./turnOnRepositories.ts";

import type { ActionKind, TrashTarget } from "@fleetfrog/protocol/domain/action";
import type { Machine } from "@fleetfrog/protocol/domain/fleet";
import type { MachineId } from "@fleetfrog/protocol/domain/machine";

interface Entry<Current> {
  readonly key: string;
  readonly current: Current;
  readonly identity: unknown;
}

export function itemKey(machineId: MachineId, item: TrashTarget) {
  return JSON.stringify(
    item._tag === "Checkout"
      ? [machineId, item._tag, item.id]
      : [machineId, item._tag, item.path, item.ref],
  );
}

export function machineProblem(machine: Machine, action: ActionKind = "Trash") {
  const label = machineLabel(machine);
  const blocker = actionBlocker(machine, action);

  if (blocker === null) {
    return null;
  }

  if (blocker._tag === "Failed") {
    return blocker.message;
  }

  if (blocker._tag === "Skipped" && blocker.reason._tag === "RepositoriesOff") {
    return turnOnRepositories(machine);
  }

  return blocker._tag === "MachineOffline"
    ? `${label} is offline. Reconnect it first.`
    : `${quotedPermission("cleanup")} is turned off on ${label}.`;
}

export function pageOf<Current extends { readonly blocked: string | null }>(
  action: ActionKind,
  target: string,
  help: string,
  entries: ReadonlyArray<Entry<Current>>,
) {
  if (!entries.length) {
    return undefined;
  }

  const identities = new Map(
    entries.map(({ key, identity }) => [key, revisionOf(action, identity)]),
  );

  return {
    current: entries.map(({ current }) => current),
    revision: revisionOf(action, [target, ...identities]),
    help,
    identities,
    blocked: new Map(entries.map(({ key, current: { blocked } }) => [key, blocked])),
  };
}
