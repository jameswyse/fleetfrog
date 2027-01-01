import { AsyncResult } from "effect/reactivity";

import { trashKeptUntil } from "@fleetfrog/protocol/domain/automation";
import { machineLabel } from "@fleetfrog/protocol/domain/fleet";
import { sameTarget, trashEntries, type TrashEntry } from "@fleetfrog/protocol/domain/trashEntries";

import { machineBlocker } from "../actions/actionAvailability.ts";

import type { ActionRun, RunsSnapshot } from "@fleetfrog/protocol/domain/activity";
import type { Fleet } from "@fleetfrog/protocol/domain/fleet";
import type { MachineId } from "@fleetfrog/protocol/domain/machine";

function activeRunOn(active: ReadonlyArray<ActionRun>, entry: TrashEntry) {
  return active.find(
    (run) =>
      run.machineId === entry.machine.id &&
      (run.request._tag === "Restore" || run.request._tag === "Purge") &&
      sameTarget(run.request.target, entry.target),
  );
}

function failedDeletion(latest: ReadonlyArray<ActionRun>, entry: TrashEntry) {
  const failed = latest.find(
    (run) =>
      run.machineId === entry.machine.id &&
      run.request._tag === "Purge" &&
      sameTarget(run.request.target, entry.target),
  );

  return failed?.state._tag === "Finished" && failed.state.outcome._tag === "Failed"
    ? failed.state.outcome.message
    : null;
}

function whenEmptied({ machine, item }: TrashEntry, automation: Fleet["automation"]) {
  const refuses = machine.connection._tag === "Online" && machineBlocker(machine, "Purge") !== null;

  return item._tag !== "Checkout" || refuses
    ? null
    : (trashKeptUntil(item.checkout, machine, automation)?.epochMilliseconds ?? null);
}

const noRuns: Pick<RunsSnapshot, "active" | "latest"> = { active: [], latest: [] };

export function repositoryTrashRows(
  fleet: Fleet,
  runs: AsyncResult.AsyncResult<RunsSnapshot, unknown>,
) {
  const { active, latest } = AsyncResult.isSuccess(runs) ? runs.value : noRuns;

  return trashEntries(fleet).map((entry) => {
    const problem = failedDeletion(latest, entry);

    return {
      entry,
      run: activeRunOn(active, entry),
      problem,
      keptUntil: problem === null ? whenEmptied(entry, fleet.automation) : null,
    };
  });
}

export function purgeableEntries(rows: ReturnType<typeof repositoryTrashRows>) {
  return rows.flatMap(({ entry, run }) =>
    run === undefined && machineBlocker(entry.machine, "Purge") === null ? [entry] : [],
  );
}

export function stayingInTrash(rows: ReturnType<typeof repositoryTrashRows>) {
  const machines = new Map<
    MachineId,
    { machineId: MachineId; machine: string; count: number; reason: string }
  >();

  for (const { entry, run } of rows) {
    const { id } = entry.machine;
    const reason = machineBlocker(entry.machine, "Purge");

    if (run === undefined && reason !== null) {
      machines.set(id, {
        machineId: id,
        machine: machineLabel(entry.machine),
        count: (machines.get(id)?.count ?? 0) + 1,
        reason,
      });
    }
  }

  return [...machines.values()];
}
