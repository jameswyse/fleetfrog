import { hostname } from "node:os";

import { DateTime, Effect } from "effect";
import { SqlClient } from "effect/sql";

import { HubCommand } from "@fleetfrog/protocol/agent/rpcs";
import { quotedPermission } from "@fleetfrog/protocol/domain/agentSettings";
import { cleanupMachineName } from "@fleetfrog/protocol/domain/containerCleanup";
import {
  protectedContainers,
  type ContainerOutcome,
} from "@fleetfrog/protocol/domain/containerControl";
import { inventoryStatus } from "@fleetfrog/protocol/domain/containers";
import { serviceProblem, type ServiceUpdate } from "@fleetfrog/protocol/domain/serviceUpdate";

import { AuditLog } from "../activity/auditLog.ts";
import { AgentSessions } from "../agents/agentSessions.ts";
import { FleetFeed } from "../catalogue/fleetFeed.ts";
import { readContainers, reportsContainers } from "./containers.ts";

import type { UserId } from "@fleetfrog/protocol/domain/user";

import type { makeControlQueries } from "./containerControl.ts";

export const makeServiceUpdates = Effect.fnUntraced(function* (
  queries: ReturnType<typeof makeControlQueries>,
  databaseHost: string | undefined,
) {
  const sql = yield* SqlClient.SqlClient;
  const feed = yield* FleetFeed;
  const sessions = yield* AgentSessions;
  const audit = yield* AuditLog;

  const check = Effect.fnUntraced(function* ({ machine: id, request }: ServiceUpdate) {
    const { machines } = yield* feed.current("admin");
    const machine = machines.find((m) => m.id === id);
    const session = (yield* sessions.online).get(id);

    if (!machine || !session) {
      return { problem: "The machine is offline." };
    }

    const caps = session.capabilities;

    if (!caps.updatesServices) {
      return { problem: "Update the agent to update services." };
    }

    if (!reportsContainers(caps) || !caps.allowedTiers.includes("container-control")) {
      return { problem: `Turn on ${quotedPermission("container-control")} on the machine first.` };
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

    const all = snapshot.inventory.containers;
    const target = "review" in request ? request.review.id : request.id;
    const c = all.find((item) => item.id === target);

    if (!c) {
      return { problem: "The container changed. Check the list and try again." };
    }

    const blocked = protectedContainers(all, hostname(), databaseHost);

    if (blocked.has(c.id)) {
      return { problem: "FleetFrog needs this container. Manage it on the machine." };
    }

    const problem = serviceProblem(c, all);

    if (problem) {
      return { problem };
    }

    if (
      "review" in request &&
      ((request.action === "restore") !== (c.replacement === "previous") ||
        request.review.previous !== c.imageId ||
        (request.action === "update" && request.review.name !== c.name))
    ) {
      return { problem: "The service changed. Review it again." };
    }

    return {
      problem: null,
      session,
      machineName: cleanupMachineName(machine, machines),
      restore: c.replacement === "previous",
    };
  });

  const run = Effect.fn("ServiceUpdates.run")(function* (
    input: ServiceUpdate,
    owner: UserId,
    grant?: string,
  ) {
    const current = yield* check(input);

    if (current.problem !== null) {
      return { changed: [], problem: current.problem } satisfies ContainerOutcome;
    }

    const { machine, request } = input;

    if ("review" in request) {
      yield* audit.record(
        {
          _tag: "ServiceUpdateRequested",
          machineId: machine,
          machineName: current.machineName,
          target: request.review.name,
          restore: current.restore,
        },
        yield* audit.person(owner),
        grant,
      );
    }

    return yield* queries.ask(machine, (requestId) =>
      sessions.send(
        machine,
        HubCommand.cases.UpdateService.make({ requestId, request }),
        current.session.since,
      ),
    );
  });

  return { check, run };
});
