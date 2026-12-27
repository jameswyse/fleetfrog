import { Effect } from "effect";
import { SqlClient } from "effect/sql";

import { machineLabel } from "@fleetfrog/protocol/domain/fleet";

import { AgentSessions } from "../agents/agentSessions.ts";
import { FleetFeed } from "../catalogue/fleetFeed.ts";
import { MachineStore } from "./machineStore.ts";

import type { MachineId } from "@fleetfrog/protocol/domain/machine";

import type { RecordChange } from "../settings/changeSettings.ts";

export const removeMachine = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const machines = yield* MachineStore;
  const feed = yield* FleetFeed;
  const sessions = yield* AgentSessions;

  return Effect.fnUntraced(
    function* <R>(machineId: MachineId, record: RecordChange<R>) {
      const machine = yield* machines.find(machineId);
      yield* machines.remove(machineId);
      yield* record({ _tag: "MachineRemoved", machineId, machineName: machineLabel(machine) });

      yield* sql.afterCommit(feed.invalidate.pipe(Effect.andThen(sessions.disconnect(machineId))));
    },
    sql.withTransaction,
    Effect.uninterruptible,
  );
});
