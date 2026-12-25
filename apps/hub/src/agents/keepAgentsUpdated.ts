import { DateTime, Duration, Effect, Schedule, SubscriptionRef } from "effect";

import { fleetFrog } from "@fleetfrog/protocol/domain/activity";
import { canUpdateAgent, willRetryUpdate } from "@fleetfrog/protocol/domain/agentUpdate";
import { machineLabel } from "@fleetfrog/protocol/domain/fleet";

import { ActivityStore } from "../activity/activityStore.ts";
import { AuditLog } from "../activity/auditLog.ts";
import { FleetFeed } from "../catalogue/fleetFeed.ts";
import { outliveFailures } from "../persistence/repeatInBackground.ts";
import { AutomationStore } from "../settings/automationStore.ts";
import { AgentUpdates, steadyFor } from "./agentUpdates.ts";

import type { Fleet, Machine } from "@fleetfrog/protocol/domain/fleet";

const retryAfter = Duration.minutes(30);

const holdsUpOthers = ({ update }: Machine, hubVersion: string) =>
  update?._tag === "Updating" || (update?._tag === "Missing" && update.version === hubVersion);

export function nextToUpdate(
  { machines, hubVersion, automation }: Fleet,
  busy: ReadonlySet<string>,
  now: DateTime.Utc,
): Machine | undefined {
  const passed = (since: DateTime.Utc, wait: Duration.Duration) =>
    DateTime.isLessThanOrEqualTo(DateTime.addDuration(since, wait), now);

  if (!automation.updateAgents || machines.some((machine) => holdsUpOthers(machine, hubVersion))) {
    return undefined;
  }

  return machines.find(
    (machine) =>
      canUpdateAgent(machine, hubVersion) &&
      machine.connection._tag === "Online" &&
      passed(machine.connection.since, steadyFor) &&
      !busy.has(machine.id) &&
      (machine.update?._tag !== "Failed" ||
        (willRetryUpdate(machine.update, automation) && passed(machine.update.at, retryAfter))),
  );
}

export const updateNextAgent = Effect.gen(function* () {
  const updates = yield* AgentUpdates;
  const feed = yield* FleetFeed;
  const activity = yield* ActivityStore;
  const audit = yield* AuditLog;

  if (yield* updates.settle) {
    yield* feed.invalidate;
  }

  const { settings } = yield* AutomationStore;

  if (!(yield* SubscriptionRef.get(settings)).updateAgents) {
    return;
  }

  const unfinished = yield* activity.unfinished({ _tag: "All" });
  const busy = new Set(unfinished.map(({ machineId }) => machineId));
  const machine = nextToUpdate(yield* feed.current("admin"), busy, yield* DateTime.now);

  if (machine === undefined) {
    return;
  }

  yield* updates.start({ machineId: machine.id, automatic: true });
  yield* feed.invalidate;
  yield* audit.record(
    {
      _tag: "AgentUpdateStarted",
      machineId: machine.id,
      machineName: machineLabel(machine),
      version: updates.targetVersion,
    },
    fleetFrog,
  );
}).pipe(Effect.catchTag(["AgentNotUpdatable", "MachineNotFound"], () => Effect.void));

export const keepAgentsUpdated = outliveFailures(updateNextAgent, "Updating agents").pipe(
  Effect.repeat(Schedule.spaced("30 seconds")),
);
