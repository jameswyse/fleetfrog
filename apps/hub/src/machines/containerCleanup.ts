import { hostname } from "node:os";

import { DateTime, Effect } from "effect";
import { SqlClient } from "effect/sql";

import { HubCommand } from "@fleetfrog/protocol/agent/rpcs";
import { quotedPermission } from "@fleetfrog/protocol/domain/agentSettings";
import {
  cleanupCandidates,
  cleanupMachineName,
  cleanupKey,
  validCleanup,
  type CleanupSelection,
} from "@fleetfrog/protocol/domain/containerCleanup";
import {
  protectedContainers,
  type ContainerOutcome,
} from "@fleetfrog/protocol/domain/containerControl";
import { inventoryStatus } from "@fleetfrog/protocol/domain/containers";

import { AuditLog } from "../activity/auditLog.ts";
import { AgentSessions } from "../agents/agentSessions.ts";
import { FleetFeed } from "../catalogue/fleetFeed.ts";
import { readContainers, reportsContainers } from "./containers.ts";

import type { MachineId } from "@fleetfrog/protocol/domain/machine";
import type { UserId } from "@fleetfrog/protocol/domain/user";

import type { makeControlQueries } from "./containerControl.ts";

const changed = "The selection changed or is in use. Review the list again.";

export const makeContainerCleanup = Effect.fnUntraced(function* (
  queries: ReturnType<typeof makeControlQueries>,
  databaseHost: string | undefined,
) {
  const sql = yield* SqlClient.SqlClient;
  const feed = yield* FleetFeed;
  const sessions = yield* AgentSessions;
  const audit = yield* AuditLog;

  const load = Effect.fnUntraced(function* (id: MachineId) {
    const { machines } = yield* feed.current("admin");
    const machine = machines.find((m) => m.id === id);
    const session = (yield* sessions.online).get(id);

    if (!machine || !session) {
      return { problem: "The machine is offline." };
    }

    const caps = session.capabilities;

    if (!caps.cleansContainers) {
      return { problem: "Update the agent to clean up Docker." };
    }

    if (!reportsContainers(caps) || !caps.allowedTiers.includes("container-cleanup")) {
      return { problem: `Turn on ${quotedPermission("container-cleanup")} on the machine first.` };
    }

    const [snapshot] = yield* readContainers(sql, [id]);

    if (
      !snapshot?.inventory ||
      !snapshot.sampledAt ||
      DateTime.isLessThan(snapshot.sampledAt, session.since) ||
      inventoryStatus(machine, snapshot, yield* DateTime.now) !== "Ready"
    ) {
      return { problem: "Wait for a current Docker reading and try again." };
    }

    const blocked = protectedContainers(snapshot.inventory.containers, hostname(), databaseHost);

    return {
      problem: null,
      session,
      blocked,
      machineName: cleanupMachineName(machine, machines),
      items: cleanupCandidates(snapshot.inventory, blocked),
    };
  });

  const check = Effect.fnUntraced(function* (selection: CleanupSelection) {
    const current = yield* load(selection.machine);

    if (current.problem !== null) {
      return current;
    }

    if (
      selection.items.some((item) => item.kind === "containers" && current.blocked.has(item.id))
    ) {
      return { problem: "FleetFrog needs this container. Manage it on the machine." };
    }

    return validCleanup(selection.items, current.items) ? current : { problem: changed };
  });

  const run = Effect.fn("ContainerCleanup.run")(function* (
    selection: CleanupSelection,
    owner: UserId,
    grant?: string,
  ) {
    const current = yield* check(selection);

    if (current.problem !== null) {
      return { changed: [], problem: current.problem } satisfies ContainerOutcome;
    }

    const { machine, items } = selection;
    yield* audit.record(
      {
        _tag: "ContainerCleanupRequested",
        machineId: machine,
        machineName: current.machineName,
        targets: items.map((item) =>
          item.name === item.id ? cleanupKey(item) : item.name + " (" + cleanupKey(item) + ")",
        ),
      },
      yield* audit.person(owner),
      grant,
    );

    return yield* queries.ask(
      machine,
      (requestId) =>
        sessions.send(
          machine,
          HubCommand.cases.CleanContainers.make({ requestId, items }),
          current.session.since,
        ),
      items.length,
    );
  });

  return { load, check, run };
});
