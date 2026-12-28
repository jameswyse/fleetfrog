import { Array as Arr, Effect, Equal, Predicate, Schema, Semaphore } from "effect";
import { SqlClient } from "effect/sql";

import { AskingReason, type ApprovalFindings } from "@fleetfrog/protocol/dashboard/approvals";
import { ActionChanged, InvalidAction } from "@fleetfrog/protocol/dashboard/clientActions";
import { ActionRequest } from "@fleetfrog/protocol/domain/action";
import { maximumBatchRuns, type CleanupRun } from "@fleetfrog/protocol/domain/activity";
import { clonePath } from "@fleetfrog/protocol/domain/checkout";
import { inspectionProblem, measuredCleanup } from "@fleetfrog/protocol/domain/cleanupEligibility";
import { machineLabel, type Fleet } from "@fleetfrog/protocol/domain/fleet";
import { MachineId } from "@fleetfrog/protocol/domain/machine";

import { machineProblem } from "../client/cleanupPage.ts";
import { blockedAction, matchesReview, type Reviewed } from "../client/gitActions.ts";
import { revisionOf } from "../client/settingActions.ts";
import { DiskUseMeasurements } from "../machines/diskUseMeasurements.ts";
import { JsonColumn } from "../persistence/database.ts";
import { showUnseen } from "./untrustedText.ts";

import type { ApprovalInspections } from "./approvalInspections.ts";

const selection = {
  machineId: MachineId,
  paths: Schema.NonEmptyArray(Schema.NonEmptyString).check(Schema.isMaxLength(maximumBatchRuns)),
};

export const ClearRebuildable = Schema.Struct({
  ...selection,
  reason: Schema.optionalKey(AskingReason),
});

const BuildClearance = Schema.Struct({ ...selection, revision: Schema.String });
const decode = Schema.decodeUnknownEffect(BuildClearance);

const decodeCleared = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ request: JsonColumn(ActionRequest.cases.ClearRebuildable) })),
);

export const buildClearance = Effect.gen(function* () {
  const disk = yield* DiskUseMeasurements;
  const sql = yield* SqlClient.SqlClient;

  const choices = Effect.fnUntraced(function* (
    fleet: Fleet,
    machineId: MachineId,
    selectedPaths?: ReadonlySet<string>,
  ) {
    const machine = fleet.machines.find(({ id }) => id === machineId);

    const blocker = machine
      ? machineProblem(machine, "ClearRebuildable")
      : "This machine was removed from FleetFrog.";

    const capabilities =
      machine?.connection._tag === "Online" ? machine.connection.capabilities : null;

    const unavailable =
      blocker ??
      (!capabilities?.checksCleanup || !capabilities.clearsRebuildable ? "Update the agent" : null);

    const latest = yield* disk.latest(machineId);
    const measured = new Map(latest?.checkouts.map((use) => [use.path, use]));

    if (measured.size) {
      const cleared = yield* sql`select distinct on (path) request_json as request from action_runs
        where machine_id=${machineId} and status='Succeeded' and request_json::json ->> '_tag'='ClearRebuildable'
        order by path,sequence desc`.pipe(Effect.flatMap(decodeCleared));

      for (const {
        request: { path, folders },
      } of cleared) {
        if (Equal.equals(measured.get(path)?.rebuildableFolders, folders)) {
          measured.delete(path);
        }
      }
    }

    const copies = fleet.repositories.flatMap((repo) =>
      repo.checkouts.flatMap(({ machineId: id, checkout }) => {
        if (id !== machineId || checkout.placement._tag !== "Repositories") {
          return [];
        }

        const { path } = checkout;
        const use = measured.get(path);

        if ((selectedPaths && !selectedPaths.has(path)) || !use?.rebuildableBytes) {
          return [];
        }

        const check = measuredCleanup(checkout, repo.key, use, { builds: true });

        const run =
          Predicate.isString(check) || !Arr.isReadonlyArrayNonEmpty(check.folders)
            ? null
            : ({
                machineId,
                target: check.target,
                request: { _tag: "ClearRebuildable", path, folders: check.folders },
              } satisfies CleanupRun);

        const blocked = unavailable ?? (Predicate.isString(check) ? check : null);

        const main = clonePath(checkout);

        return [
          {
            current: {
              path,
              folders: run?.request.folders.map((folder) => folder.path) ?? [],
              bytes: use.privateRebuildableBytes ?? use.rebuildableBytes,
              blocked,
            },
            main,
            run,
          },
        ];
      }),
    );

    const identities = new Map(
      copies.map(({ current, main, run }) => [
        current.path,
        revisionOf("ClearRebuildable", [machine?.pairedAt, main, run]),
      ]),
    );

    const selectionOf = (items: typeof copies) => ({
      copies: items,
      revision: revisionOf("builds", [
        machineId,
        items.map(({ current }) => [current.path, identities.get(current.path)]),
      ]),
    });

    return { machine, unavailable, identities, ...selectionOf(copies), selectionOf };
  });

  const list = Effect.fnUntraced(function* (fleet: Fleet, machineId: MachineId) {
    const { copies, revision, identities, unavailable } = yield* choices(fleet, machineId);

    return {
      identities,
      current: { machineId, blocked: unavailable, copies: copies.map(({ current }) => current) },
      revision,
      help:
        unavailable ??
        "Give machineId and the paths of the copies to clear. One approval covers every listed build folder in those copies. Measure disk use first if a copy is missing.",
    };
  });

  const ask = Effect.fnUntraced(function* (
    fleet: Fleet,
    { machineId, paths, reason }: typeof ClearRebuildable.Type,
    reviewed: Reviewed,
  ) {
    const page = yield* choices(fleet, machineId);
    const prior = yield* reviewed(page);
    const wanted = new Set(paths);

    if (wanted.size !== paths.length || paths.some((path) => !prior.has(path))) {
      return yield* new InvalidAction({ reason: "Choose each listed copy once." });
    }

    const chosen = page.selectionOf(page.copies.filter(({ current }) => wanted.has(current.path)));

    if (
      !page.machine ||
      chosen.copies.length !== paths.length ||
      paths.some((path) => !matchesReview(prior, page.identities, path))
    ) {
      return yield* new ActionChanged();
    }

    for (const { current, run } of chosen.copies) {
      if (current.blocked || !run) {
        return yield* blockedAction(current.blocked ?? "No build files");
      }
    }

    return {
      action: "ClearRebuildable" as const,
      name: "build files",
      machine: machineLabel(page.machine),
      input: {
        machineId,
        paths,
        revision: chosen.revision,
        ...(reason !== undefined && { reason }),
      },
      revision: chosen.revision,
      target: revisionOf("builds", [machineId, paths.toSorted()]),
      seen: [],
    };
  });

  const review = Effect.fnUntraced(function* (
    fleet: Fleet,
    id: string,
    input: unknown,
    inspections: ApprovalInspections,
    opened?: boolean,
  ) {
    const { machineId, paths, revision } = yield* decode(input);
    const page = yield* choices(fleet, machineId, new Set(paths));
    const runs: CleanupRun[] = [];
    let checking = false;
    const blocked = page.copies.find(({ current }) => current.blocked)?.current;

    let problem =
      page.unavailable ?? (blocked ? `${showUnseen(blocked.path)}: ${blocked.blocked}` : null);

    const items = [];

    if (page.revision !== revision || page.copies.length !== paths.length) {
      problem ??= "These folders changed. Measure disk use and ask for a new request.";
    } else if (!problem) {
      const limit = opened === undefined ? undefined : yield* Semaphore.make(2);

      for (const { current, run, main } of page.copies) {
        if (!run) {
          problem = `${showUnseen(current.path)}: No build files`;
          break;
        }

        const { path, bytes, folders } = current;
        const key = JSON.stringify([id, path]);

        if (opened !== undefined) {
          yield* inspections.start(
            key,
            {
              scan: revision,
              selection: {
                machineId,
                path: main,
                worktree: main === path ? null : path,
                localOnly: true,
              },
            },
            opened,
            limit,
          );
        }

        const latest = inspections.latest(key, revision);
        checking ||= latest.checking;
        const result = latest.result;

        const issue =
          !result || result._tag === "Failed"
            ? (result?.message ?? "Check this folder again.")
            : inspectionProblem(path, main, run.target, result);

        if (issue) {
          const retry =
            result?._tag === "Failed"
              ? "Reload this page to try again."
              : "After fixing this, wait a minute and reload this page.";

          const reason = /[.!?]$/.test(issue) ? issue : `${issue}.`;
          problem ??= `${showUnseen(path)}: ${reason} ${retry}`;
        }

        items.push({ path: showUnseen(path), bytes, folders: folders.map(showUnseen) });
        runs.push(run);
      }
    }

    const findings: ApprovalFindings = {
      _tag: "ClearRebuildable",
      machine: page.machine ? showUnseen(machineLabel(page.machine)) : "Removed machine",
      items,
    };

    return {
      machine: page.machine && machineLabel(page.machine),
      title: "build files",
      checking,
      problem,
      facts: [page.revision, findings, problem, checking],
      builds: runs,
      describe: () => (!checking && items.length ? findings : null),
    };
  });

  return { list, ask, review };
});
