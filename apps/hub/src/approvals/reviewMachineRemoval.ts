import { Schema, Struct } from "effect";

import { machineLabel } from "@fleetfrog/protocol/domain/fleet";
import { MachineId } from "@fleetfrog/protocol/domain/machine";

import { revisionOf } from "../client/settingActions.ts";
import { showUnseen } from "./untrustedText.ts";

import type { ApprovalFindings } from "@fleetfrog/protocol/dashboard/approvals";
import type { Fleet } from "@fleetfrog/protocol/domain/fleet";

export const MachineRemoval = Schema.Struct({ machineId: MachineId });

type RemovalFindings = Extract<ApprovalFindings, { _tag: "RemoveMachine" }>;

export const removalRevision = (facts: unknown) => revisionOf("RemoveMachine", facts);

export function findMachineRemoval(fleet: Fleet, { machineId }: typeof MachineRemoval.Type) {
  const machine = fleet.machines.find(({ id }) => id === machineId);

  if (!machine) {
    return {
      title: undefined,
      machine: undefined,
      facts: null,
      removal: null,
      problem: "This machine isn't in FleetFrog any more.",
      describe: () => null,
    };
  }

  const copies = [...fleet.repositories, ...fleet.archive].flatMap(({ key, checkouts }) =>
    checkouts.flatMap((copy) => (copy.machineId === machineId ? [key] : [])),
  );

  const { connection, purpose, links, discoveryRoots, archiveFolder, groupId, pairedAt } = machine;
  const group = fleet.groups.find(({ id }) => id === groupId)?.name;

  const findings = {
    _tag: "RemoveMachine",
    machine: showUnseen(machineLabel(machine)),
    hostname: showUnseen(machine.info.hostname),
    online: connection._tag === "Online",
    lastSeenAt: connection._tag === "Online" ? null : connection.lastSeenAt,
    purpose,
    group: group === undefined ? null : showUnseen(group),
    links: links.map(({ name, address }) => showUnseen(`${name} (${address})`)),
    repoFolders: discoveryRoots.map(({ path }) => showUnseen(path)),
    archiveFolder: archiveFolder && showUnseen(archiveFolder),
    copies: copies.length,
    repositories: new Set(copies).size,
  } satisfies Omit<RemovalFindings, "changedSinceAsked">;

  const facts = [machineId, pairedAt, Struct.omit(findings, ["online", "lastSeenAt"])];

  return {
    title: machineLabel(machine),
    machine: undefined,
    facts,
    removal: findings,
    problem: null,
    describe: (seen: ReadonlySet<string>): RemovalFindings => ({
      ...findings,
      changedSinceAsked: !seen.has(removalRevision(facts)),
    }),
  };
}
