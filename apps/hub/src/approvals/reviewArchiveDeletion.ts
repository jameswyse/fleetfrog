import { Schema } from "effect";

import { archiveCopies } from "@fleetfrog/protocol/domain/archiveCopies";
import { machineLabel } from "@fleetfrog/protocol/domain/fleet";
import { MachineId } from "@fleetfrog/protocol/domain/machine";

import { machineProblem } from "../client/cleanupPage.ts";
import { revisionOf } from "../client/settingActions.ts";
import { showUnseen } from "./untrustedText.ts";

import type { ApprovalFindings } from "@fleetfrog/protocol/dashboard/approvals";
import type { TargetedRun } from "@fleetfrog/protocol/domain/activity";
import type { Fleet } from "@fleetfrog/protocol/domain/fleet";
import type { SharedArchiveEntry } from "@fleetfrog/protocol/domain/sharedArchive";

export const ArchiveDeletion = Schema.Struct({
  target: MachineId,
  ids: Schema.NonEmptyArray(Schema.String),
  records: Schema.String,
});

type Entry = typeof SharedArchiveEntry.Type;

export function archiveDeletionRequest(
  machine: string,
  target: MachineId,
  entries: readonly Entry[],
) {
  const ids = entries.map(({ record }) => record.id);

  const records = revisionOf(
    "DeleteArchive",
    entries.map(({ record }) => record),
  );

  return {
    target: revisionOf("DeleteArchive", [target, ids.toSorted()]),
    name: entries.length === 1 ? "1 saved copy" : `${entries.length} saved copies`,
    machine,
    input: { target, ids, records },
    seen: [],
    revision: records,
  };
}

export function findArchiveDeletion(
  fleet: Fleet,
  entries: readonly Entry[],
  input: typeof ArchiveDeletion.Type,
) {
  const machine = fleet.machines.find((m) => m.id === input.target);
  const byId = new Map(entries.map((entry) => [entry.record.id, entry]));
  const chosen = input.ids.flatMap((id) => byId.get(id) ?? []);
  const label = machine ? showUnseen(machineLabel(machine)) : "";

  const items = chosen.map((entry) => {
    const { record } = entry;
    const copies = archiveCopies(fleet, entries, entry);

    return {
      id: record.id,
      path: showUnseen(record.originalPath),
      source: showUnseen(entry.sourceName),
      archivedAt: record.archivedAt,
      storedBytes: record.storedBytes,
      matchingCopy: copies.matchingIds.some((id) => !input.ids.includes(id)),
      checkoutMachines: copies.checkoutMachines.map(showUnseen),
    };
  });

  const problem =
    archiveDeletionRequest(label, input.target, chosen).revision !== input.records
      ? "The saved copies changed. Ask for a new request."
      : !machine
        ? "Choose a connected machine."
        : machineProblem(machine, "DeleteArchive");

  return {
    title: undefined,
    machine: label,
    facts: [items, machine?.pairedAt, label, problem],
    problem,
    runs: problem
      ? []
      : chosen.map(({ record }): TargetedRun => ({
          machineId: input.target,
          request: { _tag: "DeleteArchive", record },
        })),
    describe: (): ApprovalFindings => ({ _tag: "DeleteArchive", items, machine: label }),
  };
}
