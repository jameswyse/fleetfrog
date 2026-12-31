import { randomUUID } from "node:crypto";

import { Clock, Deferred, Duration, Effect, Equal, Option, Schema, Struct } from "effect";

import { ActionChanged, InvalidAction } from "@fleetfrog/protocol/dashboard/clientActions";
import { actionBlocker } from "@fleetfrog/protocol/domain/actionAvailability";
import { quotedPermission } from "@fleetfrog/protocol/domain/agentSettings";
import { agentBehindHub } from "@fleetfrog/protocol/domain/agentUpdate";
import { machineLabel } from "@fleetfrog/protocol/domain/fleet";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { InspectionResult, nothingUnique } from "@fleetfrog/protocol/domain/trash";
import { outlineCell, workingTreesOf } from "@fleetfrog/protocol/domain/workingTrees";

import { inspectInBackground } from "../agents/inspectCheckout.ts";
import { FleetFeed } from "../catalogue/fleetFeed.ts";
import { blockedAction, unavailable } from "./gitActions.ts";
import { revisionOf } from "./settingActions.ts";

import type { DateTime } from "effect";

import type { Fleet, Machine } from "@fleetfrog/protocol/domain/fleet";
import type { RepositoryKey } from "@fleetfrog/protocol/domain/repositoryIdentity";
import type { Inspection, WorktreeInspection } from "@fleetfrog/protocol/domain/trash";

import type { InspectedCheckout } from "../agents/inspectCheckout.ts";
import type { Grant } from "../approvals/approvalRequests.ts";

const mostRunning = 4;
const mostFinished = 16;
const heldFor = Duration.minutes(30);
const longestWait = Duration.seconds(5);

export const Inspect = Schema.Struct({
  target: Schema.NonEmptyString,
  machineId: MachineId,
  path: Schema.NonEmptyString,
});

export interface HeldInspection {
  readonly id: string;
  readonly copy: { readonly machineId: MachineId; readonly name: string; readonly path: string };
  readonly clonePath: string;
  readonly repositoryKey: RepositoryKey;
  readonly pairedAt: DateTime.Utc;
  readonly startedAt: number;
  readonly answer: Deferred.Deferred<InspectionResult>;
}

const invalid = (reason: string) => new InvalidAction({ reason });

function inspectionProblem(machine: Machine) {
  const blocker = actionBlocker(machine, "Trash");

  if (blocker === null) {
    return null;
  }

  return blocker._tag === "MachineOffline"
    ? `${machineLabel(machine)} is offline. Reconnect it first.`
    : `An inspection needs ${quotedPermission("cleanup")}, which is turned off on ${machineLabel(machine)}.`;
}

export function inspectableCopies(
  { repositories, archive, machines, hubVersion }: Fleet,
  target: string,
) {
  return [...repositories, ...archive]
    .filter(({ key }) => key === target)
    .flatMap(({ key, checkouts }) =>
      machines.flatMap((machine) => {
        const entries = checkouts.filter(({ machineId }) => machineId === machine.id);
        const problem = inspectionProblem(machine);

        return outlineCell({ entries, ignoredBranches: [] }).flatMap((clone) =>
          workingTreesOf(clone).map(({ kind, path, branch, presence, entry, git }) => {
            const away = entry?.checkout.unavailable ?? clone.main?.entry?.checkout.unavailable;

            return {
              current: {
                machineId: machine.id,
                machine: machineLabel(machine),
                path,
                kind,
                branch,
                presence,
                archived: (entry ?? clone.main?.entry)?.checkout.placement._tag === "Archive",
                blocked: problem ?? (away ? unavailable : null),
              },
              repositoryKey: key,
              pairedAt: machine.pairedAt,
              git,
              agentOutdated: agentBehindHub(machine, hubVersion),
              selection: {
                machineId: machine.id,
                path: clone.path,
                worktree: kind === "Linked" ? path : null,
              } satisfies InspectedCheckout,
            };
          }),
        );
      }),
    );
}

export type InspectableCopy = ReturnType<typeof inspectableCopies>[number];

export const outdatedAgent =
  "The machine's agent is older than this hub. Update FleetFrog on it first.";

export type InspectedFolder = Pick<HeldInspection, "clonePath" | "repositoryKey" | "pairedAt"> & {
  readonly copy: Pick<HeldInspection["copy"], "machineId" | "path">;
};

export const findInspected = (
  fleet: Fleet,
  { copy, clonePath, repositoryKey, pairedAt }: InspectedFolder,
) =>
  inspectableCopies(fleet, repositoryKey).find(
    ({ current, selection, pairedAt: pairedNow }) =>
      current.machineId === copy.machineId &&
      current.path === copy.path &&
      selection.path === clonePath &&
      Equal.equals(pairedNow, pairedAt),
  );

const inspectRevision = (target: string, copies: ReturnType<typeof inspectableCopies>) =>
  revisionOf("inspect", [
    target,
    copies.map(({ current, selection, pairedAt }) => [selection, pairedAt, current.blocked]),
  ]);

function countNames(inspection: Inspection | WorktreeInspection) {
  const { caches, ignored } = inspection;

  return {
    ignored: ignored.total,
    caches: {
      total: caches.length,
      bytes: caches.reduce((total, { sizeBytes }) => total + sizeBytes, 0),
    },
  };
}

export function summariseInspection(result: InspectionResult) {
  return InspectionResult.match(result, {
    Failed: ({ message }) => ({ state: "Failed" as const, message }),
    Inspected: ({ inspection }) => ({
      state: "Checked" as const,
      nothingUnique: nothingUnique(inspection),
      ...Struct.omit(inspection, [
        "fingerprint",
        "cacheDeletionFingerprint",
        "unpushedBranches",
        "names",
      ]),
      unpushedBranches: inspection.unpushedBranches.length,
      ...countNames(inspection),
    }),
    WorktreeInspected: ({ inspection }) => ({
      state: "Checked" as const,
      ...Struct.omit(inspection, ["fingerprint", "path", "names"]),
      ...countNames(inspection),
    }),
  });
}

export function namesInspected(result: InspectionResult) {
  if (result._tag === "Failed") {
    return { state: "Failed" as const, message: result.message };
  }

  const { ignored, caches, names } = result.inspection;

  return {
    state: "Checked" as const,
    ...(result._tag === "Inspected" && {
      unpushedBranches: result.inspection.unpushedBranches,
    }),
    ...(names && { names }),
    ignored,
    caches: caches.toSorted((left, right) => right.sizeBytes - left.sizeBytes),
  };
}

export const checkoutInspections = Effect.gen(function* () {
  const feed = yield* FleetFeed;
  const inspect = yield* inspectInBackground;
  const held = new Map<string, ReadonlyArray<HeldInspection>>();

  const heldBy = ({ owner, id }: Grant) => JSON.stringify([owner, id]);

  const forgetOld = Clock.currentTimeMillis.pipe(
    Effect.map((now) => {
      for (const [client, inspections] of held) {
        const recent = inspections.filter(
          ({ startedAt }) => now - startedAt < Duration.toMillis(heldFor),
        );

        if (recent.length) {
          held.set(client, recent);
        } else {
          held.delete(client);
        }
      }

      return now;
    }),
  );

  const readCopies = Effect.fnUntraced(function* (caller: Grant, target?: string) {
    const fleet = yield* feed.current(caller.role);

    if (target === undefined) {
      const repositories = new Map(
        [...fleet.archive, ...fleet.repositories].map(({ key, name, label }) => [
          key,
          { key, name, label },
        ]),
      );

      return {
        current: [...repositories.values()],
        help: "Give a repo key to see the copies you can inspect.",
      };
    }

    const copies = inspectableCopies(fleet, target);

    if (!copies.length) {
      return yield* invalid("Choose a listed repo.");
    }

    return {
      current: copies.map(({ current }) => current),
      revision: inspectRevision(target, copies),
      help: "Give the machineId and path of one copy to check what only it holds, as the dashboard does before a cleanup. It fetches from the remote if the machine allows it, and doesn't change working files.",
    };
  });

  const find = Effect.fnUntraced(function* (caller: Grant, target: string | undefined) {
    yield* forgetOld;
    const found = held.get(heldBy(caller))?.find(({ id }) => id === target);

    if (!found) {
      return yield* invalid("This inspection isn't available. Inspect the copy again.");
    }

    return found;
  });

  const readInspection = Effect.fnUntraced(function* (
    caller: Grant,
    target: string | undefined,
    detail: "counts" | "names",
  ) {
    const { copy, answer } = yield* find(caller, target);
    const result = yield* Deferred.await(answer).pipe(Effect.timeoutOption(longestWait));

    if (Option.isNone(result)) {
      return {
        current: { ...copy, state: "Checking" },
        help: "The machine is still checking. List this area again with the same ID.",
      };
    }

    return detail === "names"
      ? {
          current: { ...copy, ...namesInspected(result.value) },
          help: "Tools rebuild caches. Anything under ignored is only on this machine.",
        }
      : {
          current: { ...copy, ...summariseInspection(result.value) },
          help: "These are counts. List inspection-files with the same ID for names and sizes. To move the copy to the Trash, list the trash area with the same ID, or the remove-worktree area for a linked worktree. Files can change after an inspection.",
        };
  });

  const run = Effect.fnUntraced(function* (
    caller: Grant,
    { target, machineId, path }: typeof Inspect.Type,
    revision: string,
  ) {
    yield* caller.fleetActions;
    const copies = inspectableCopies(yield* feed.current(caller.role, true), target);

    if (inspectRevision(target, copies) !== revision) {
      return yield* new ActionChanged();
    }

    const copy = copies.find(
      ({ current }) => current.machineId === machineId && current.path === path,
    );

    if (!copy) {
      return yield* invalid("Choose a copy listed in the inspect area.");
    }

    if (copy.current.blocked) {
      return yield* blockedAction(copy.current.blocked);
    }

    const startedAt = yield* forgetOld;
    const client = heldBy(caller);
    const earlier = held.get(client) ?? [];

    const running = earlier.filter(({ answer }) => !Deferred.isDoneUnsafe(answer));
    const finished = earlier.filter(({ answer }) => Deferred.isDoneUnsafe(answer));

    if (running.length >= mostRunning) {
      return yield* blockedAction("Wait for one of your inspections to finish first.");
    }

    const inspection: HeldInspection = {
      id: randomUUID(),
      copy: { machineId, name: copy.current.machine, path },
      clonePath: copy.selection.path,
      repositoryKey: copy.repositoryKey,
      pairedAt: copy.pairedAt,
      startedAt,
      answer: Deferred.makeUnsafe(),
    };

    held.set(client, [...finished.slice(-mostFinished), ...running, inspection]);

    yield* inspect(copy.selection, (result) => Deferred.succeed(inspection.answer, result));

    return {
      result: { inspectionId: inspection.id },
      help: "Give inspectionId as target in the inspection area for what it found. It can take a few minutes, and the hub keeps it for up to 30.",
    };
  });

  return { find, readCopies, readInspection, run };
});
