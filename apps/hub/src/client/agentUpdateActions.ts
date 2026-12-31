import { Effect, Schema } from "effect";

import { InvalidAction } from "@fleetfrog/protocol/dashboard/clientActions";
import {
  agentBehindHub,
  agentUpdateAvailable,
  canUpdateAgent,
  replaceByHand,
  replacedByHand,
  updateRefusal,
} from "@fleetfrog/protocol/domain/agentUpdate";
import { machineLabel } from "@fleetfrog/protocol/domain/fleet";
import { MachineId } from "@fleetfrog/protocol/domain/machine";

import { ActivityStore } from "../activity/activityStore.ts";
import { AgentUpdates } from "../agents/agentUpdates.ts";
import { FleetFeed } from "../catalogue/fleetFeed.ts";
import { isStorageError, logStorageFailure } from "../persistence/storageFailure.ts";
import { blockedAction, matchesReview, type Reviewed } from "./gitActions.ts";
import { revisionOf } from "./settingActions.ts";

import type { Fleet, Machine } from "@fleetfrog/protocol/domain/fleet";

import type { Grant } from "../approvals/approvalRequests.ts";
import type { RecordChange } from "../settings/changeSettings.ts";

export const UpdateAgent = Schema.Struct({
  target: Schema.NonEmptyString,
  machineIds: Schema.optionalKey(Schema.NonEmptyArray(MachineId)),
});

type RunCounts = ReadonlyMap<string, number>;

function updateState(machine: Machine, hubVersion: string) {
  const { update } = machine;

  if (update?._tag === "Missing") {
    return { state: "NotBack", version: update.version } as const;
  }

  if (machine.waitingForRelease || replacedByHand(machine, hubVersion)) {
    return { state: "OutOfDate" } as const;
  }

  if (!agentBehindHub(machine, hubVersion)) {
    return { state: "UpToDate" } as const;
  }

  if (update?._tag === "Failed") {
    return { state: "Failed", version: update.version, message: update.message } as const;
  }

  return update ? ({ state: "Updating" } as const) : ({ state: "OutOfDate" } as const);
}

const busy =
  "Repo actions are queued or running, and restarting the agent would stop them. Wait for them to finish or cancel them.";

function updateProblem(machine: Machine, hubVersion: string, runs: number) {
  if (replacedByHand(machine, hubVersion)) {
    return replaceByHand(machine);
  }

  if (machine.waitingForRelease) {
    return `The agent for FleetFrog ${hubVersion} isn't available yet. Try again after it's released.`;
  }

  if (!agentBehindHub(machine, hubVersion)) {
    return "The agent is up to date.";
  }

  if (machine.connection._tag === "Offline") {
    return "It's offline. Reconnect it first.";
  }

  if (machine.update?._tag === "Updating") {
    return "An update is already in progress.";
  }

  if (runs > 0) {
    return busy;
  }

  return (
    updateRefusal(machine) ??
    (canUpdateAgent(machine, hubVersion) ? null : "The agent can't update right now.")
  );
}

function updatePage({ machines, hubVersion }: Fleet, runs: RunCounts, target: string) {
  const selected = machines.filter(
    (machine) =>
      machine.id === target ||
      (target === "all" &&
        (agentUpdateAvailable(machine, hubVersion) || machine.update?._tag === "Missing")),
  );

  const entries = selected.map((machine) => {
    const { id, pairedAt, info, update } = machine;
    const runsInProgress = runs.get(id) ?? 0;
    const blocked = updateProblem(machine, hubVersion, runsInProgress);

    return {
      current: {
        machineId: id,
        name: machineLabel(machine),
        agentVersion: info.agentVersion,
        update: updateState(machine, hubVersion),
        runsInProgress,
        blocked,
      },
      identity: revisionOf("agent", [
        pairedAt,
        info.agentVersion,
        update?._tag ?? null,
        update?.version,
        blocked,
      ]),
    };
  });

  const identities = new Map(
    entries.map(({ current, identity }) => [current.machineId, identity] as const),
  );

  return {
    current: {
      hubVersion,
      machines: entries.map(({ current }) => current),
      ...(target === "all" && { otherMachines: machines.length - selected.length }),
    },
    identities,
    revision: revisionOf("update-agent", [target, hubVersion, ...identities]),
  };
}

export const agentUpdateActions = Effect.gen(function* () {
  const feed = yield* FleetFeed;
  const updates = yield* AgentUpdates;
  const activity = yield* ActivityStore;

  const page = Effect.fnUntraced(function* (caller: Grant, target: string, fresh?: boolean) {
    const unfinished = yield* activity.unfinished({ _tag: "All" });
    const runs = Map.groupBy(unfinished, ({ machineId }) => machineId);

    return updatePage(
      yield* feed.current(caller.role, fresh),
      new Map([...runs].map(([machineId, { length }]) => [machineId, length])),
      target,
    );
  });

  const read = Effect.fnUntraced(function* (caller: Grant, target: string) {
    const found = yield* page(caller, target);

    if (target !== "all" && !found.current.machines.length) {
      return yield* new InvalidAction({ reason: "Give a listed machine ID or all as target." });
    }

    return {
      ...found,
      help: "Each agent installs the hub's version and restarts, so its machine disconnects briefly. Use the same target. With all, machineIds chooses some of them. Without machineIds, all leaves out agents whose last update failed. Blocked machines are skipped.",
    };
  });

  const run = Effect.fnUntraced(function* (
    caller: Grant,
    { target, machineIds }: typeof UpdateAgent.Type,
    review: Reviewed,
    record: RecordChange<never>,
  ) {
    yield* caller.fleetActions;
    const { current, identities, revision } = yield* page(caller, target, true);
    const reviewed = yield* review({ identities, revision });
    const listed = new Map(current.machines.map((machine) => [machine.machineId, machine]));

    const chosen = [
      ...new Set(machineIds ?? Array.from(reviewed.keys(), (id) => MachineId.make(id))),
    ];

    if (!chosen.length || chosen.some((id) => !reviewed.has(id))) {
      return yield* new InvalidAction({
        reason: "Choose machines listed in the update-agent area for this target.",
      });
    }

    const problemWith = (id: MachineId) => {
      const machine = listed.get(id);

      if (machine?.blocked) {
        return machine.blocked;
      }

      if (!machine || !matchesReview(reviewed, identities, id)) {
        return "It changed since you listed it. List it again.";
      }

      return !machineIds && target === "all" && machine.update.state === "Failed"
        ? "Its last update failed. Check the message, then name it to try again."
        : null;
    };

    const start = Effect.fnUntraced(function* (machineId: MachineId) {
      const problem = problemWith(machineId);

      if (problem) {
        return problem;
      }

      yield* record(yield* updates.start({ machineId, automatic: false })).pipe(
        Effect.catch(logStorageFailure),
      );

      return null;
    });

    const unavailable = "The update couldn't start. List it again.";

    const results = yield* Effect.forEach(chosen, (machineId) =>
      start(machineId).pipe(
        Effect.catchTag("AgentNotUpdatable", (error) =>
          Effect.succeed(error.busy ? busy : unavailable),
        ),
        Effect.catch((error) =>
          (isStorageError(error) ? logStorageFailure(error) : Effect.void).pipe(
            Effect.as(unavailable),
          ),
        ),
        Effect.map((skipped) => ({
          machineId,
          name: listed.get(machineId)?.name ?? null,
          skipped,
        })),
      ),
    );

    yield* feed.invalidate;

    const restarting = results.flatMap(({ skipped, ...machine }) => (skipped ? [] : [machine]));

    if (!restarting.length) {
      return yield* blockedAction(
        results
          .map(
            ({ machineId, name, skipped }) =>
              `${name === null ? machineId : `${name} (${machineId})`} wasn't updated. ${skipped}`,
          )
          .join("\n"),
      );
    }

    return {
      result: {
        version: current.hubVersion,
        restarting,
        skipped: results.filter(({ skipped }) => skipped),
      },
      help: "Each machine in restarting installs the update, restarts and reconnects. Check update-agent with each machine ID for how it went.",
    };
  });

  return { read, run };
});
