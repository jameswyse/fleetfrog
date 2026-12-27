import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { AskingReason } from "@fleetfrog/protocol/dashboard/approvals";
import { ActionChanged } from "@fleetfrog/protocol/dashboard/clientActions";

import { askForApproval, lockRequests, type Grant } from "../approvals/approvalRequests.ts";
import { findMachineRemoval, MachineRemoval } from "../approvals/reviewMachineRemoval.ts";
import { FleetFeed } from "../catalogue/fleetFeed.ts";
import { revisionOf } from "./settingActions.ts";

import type { Fleet } from "@fleetfrog/protocol/domain/fleet";
import type { MachineId } from "@fleetfrog/protocol/domain/machine";

export const RemoveMachine = Schema.Struct({
  ...MachineRemoval.fields,
  reason: Schema.optionalKey(AskingReason),
});

function removalPage(fleet: Fleet, machineId: MachineId) {
  const { title, facts, describe } = findMachineRemoval(fleet, { machineId });

  return {
    title,
    current: { machineId, ...describe() },
    revision: revisionOf("RemoveMachine", facts),
    help: "Give machineId to ask your person to remove this machine from FleetFrog. They see what FleetFrog would forget on a page and approve it there. It deletes the machine's settings and its last week of readings, stops listing its copies and disconnects its agent. Files on the machine and sessions already collected stay. To use it with FleetFrog again, your person has to pair it again. Give a short reason for them to read, without secrets.",
  };
}

export const machineRemovalActions = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const feed = yield* FleetFeed;

  const ask = Effect.fnUntraced(function* (
    caller: Grant,
    input: typeof RemoveMachine.Type,
    revision: string,
  ) {
    yield* lockRequests(caller.owner);
    yield* caller.fleetActions;
    const page = removalPage(yield* feed.current(caller.role, true), input.machineId);

    if (page.title === undefined || page.revision !== revision) {
      return yield* new ActionChanged();
    }

    return yield* askForApproval(caller, {
      action: "RemoveMachine",
      target: input.machineId,
      name: page.title,
      input,
      revision,
      seen: [],
    });
  }, sql.withTransaction);

  const read = (fleet: Fleet, machineId: MachineId) => {
    const { title: _, ...page } = removalPage(fleet, machineId);

    return page;
  };

  return { read, ask };
});
