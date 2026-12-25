import { DateTime } from "effect";

import { machineLabel } from "@fleetfrog/protocol/domain/fleet";

import { workingState } from "../../projects/workingState.ts";

import type { ProjectSelection } from "@fleetfrog/protocol/dashboard/clientGrants";
import type { Fleet } from "@fleetfrog/protocol/domain/fleet";
import type { SessionWorkspace } from "@fleetfrog/protocol/domain/sessionHandover";
import type { ProjectSnapshot, WorkingState } from "@fleetfrog/protocol/projects";

const mostFiles = 50;

const list = new Intl.ListFormat("en-AU");

const counted = (count: number, one: string, many = `${one}s`) =>
  `${count} ${count === 1 ? one : many}`;

function isWithin(folder: string, path: string) {
  return folder === path || folder.startsWith(`${path}${path.includes("\\") ? "\\" : "/"}`);
}

interface Place {
  readonly machine: string;
  readonly online: boolean;
  readonly path: string;
  readonly branch: string | null;
}

export function describeWork(
  { machine, online, path, branch }: Place,
  state: WorkingState | null,
): string {
  const place = `${path} on ${machine}`;
  const offline = online ? "" : ` ${machine} is offline.`;

  if (state === null) {
    return `FleetFrog couldn't read the Git state of ${place}, so there may be work only there.${offline}`;
  }

  const { uncommitted, ahead, stashes = 0, operation } = state;

  const held = [
    ...(uncommitted > 0 ? [counted(uncommitted, "uncommitted change")] : []),
    ...(ahead ? [`${counted(ahead, "unpushed commit")}${branch ? ` on ${branch}` : ""}`] : []),
    ...(stashes > 0 ? [counted(stashes, "stash", "stashes")] : []),
    ...(operation ? [`an unfinished ${operation}`] : []),
  ];

  const unknown =
    ahead === null ? ` FleetFrog can't tell whether its commits have been pushed.` : "";

  if (held.length === 0) {
    return ahead === null
      ? `Nothing was uncommitted in ${place}.${unknown}${offline}`
      : `Nothing was uncommitted or unpushed in ${place}.${offline}`;
  }

  return `This work exists only in ${place}: ${list.format(held)}.${unknown}${
    online
      ? ""
      : ` ${machine} is offline, so it can't be copied from there until the machine is back.`
  }`;
}

export function sessionWorkspace(
  fleet: Fleet,
  { repositories }: ProjectSnapshot,
  selection: ProjectSelection,
  session: { readonly machine: string; readonly folder: string | null },
): SessionWorkspace | null {
  const { folder } = session;
  const machine = fleet.machines.find(({ id }) => id === session.machine);

  if (folder === null || machine === undefined) {
    return null;
  }

  const shared = new Set(repositories.map(({ key }) => key));

  const [checkout] = [...fleet.repositories, ...fleet.archive]
    .filter(({ key }) => selection === "all" || shared.has(key))
    .flatMap(({ checkouts }) => checkouts)
    .filter((held) => held.machineId === machine.id && isWithin(folder, held.checkout.path))
    .map((held) => held.checkout)
    .toSorted((a, b) => b.path.length - a.path.length);

  if (checkout === undefined) {
    return null;
  }

  const git = checkout.status._tag === "Read" ? checkout.status.git : null;
  const state = workingState(checkout);

  const place = {
    machine: machineLabel(machine),
    online: machine.connection._tag === "Online",
    path: checkout.path,
    branch: git && git.head._tag !== "Detached" ? git.head.name : null,
  };

  return {
    summary: describeWork(place, state),
    ...place,
    lastCommit: git?.lastCommit
      ? { sha: git.lastCommit.sha, subject: git.lastCommit.subject }
      : null,
    checkedAt: DateTime.formatIso(checkout.scannedAt),
    state,
    uncommittedFiles: git
      ? [...git.changed.items.map(({ path }) => path), ...git.untracked.items].slice(0, mostFiles)
      : [],
  };
}
