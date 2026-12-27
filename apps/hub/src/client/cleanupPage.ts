import { actionBlocker } from "@fleetfrog/protocol/domain/actionAvailability";
import { machineLabel } from "@fleetfrog/protocol/domain/fleet";

import { revisionOf } from "./settingActions.ts";

import type { ActionKind } from "@fleetfrog/protocol/domain/action";
import type { Machine } from "@fleetfrog/protocol/domain/fleet";

interface Entry<Current> {
  readonly key: string;
  readonly current: Current;
  readonly identity: unknown;
}

export function machineProblem(machine: Machine) {
  const label = machineLabel(machine);
  const blocker = actionBlocker(machine, "Trash");

  if (blocker === null) {
    return null;
  }

  if (!machine.features.repositories) {
    return `Turn on Repositories for ${label} first.`;
  }

  return blocker._tag === "MachineOffline"
    ? `${label} is offline. Reconnect it first.`
    : `${label} doesn't allow cleanup actions.`;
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
