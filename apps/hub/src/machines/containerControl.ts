import { hostname } from "node:os";

import { Config, Context, DateTime, Effect, Layer, PubSub, Redacted } from "effect";
import { SqlClient } from "effect/sql";

import { HubCommand } from "@fleetfrog/protocol/agent/rpcs";
import { quotedPermission } from "@fleetfrog/protocol/domain/agentSettings";
import {
  affected,
  protectedContainers,
  type ContainerControl,
  type ContainerMember,
  type ContainerOutcome,
} from "@fleetfrog/protocol/domain/containerControl";
import { inventoryStatus } from "@fleetfrog/protocol/domain/containers";
import { machineLabel } from "@fleetfrog/protocol/domain/fleet";

import { AuditLog } from "../activity/auditLog.ts";
import { AgentSessions } from "../agents/agentSessions.ts";
import { makeAgentQueries } from "../agents/makeAgentQueries.ts";
import { FleetFeed } from "../catalogue/fleetFeed.ts";
import { makeContainerCleanup } from "./containerCleanup.ts";
import { readContainers, reportsContainers } from "./containers.ts";
import { makeServiceUpdates } from "./serviceUpdate.ts";

import type { Duration } from "effect";

import type { MachineId } from "@fleetfrog/protocol/domain/machine";
import type { UserId } from "@fleetfrog/protocol/domain/user";

import type { StorageError } from "../persistence/storageFailure.ts";

export function refused(problem: string): ContainerOutcome {
  return { changed: [], problem };
}

export const makeControlQueries = (timeout: Duration.Input = "95 seconds") => {
  const queries = makeAgentQueries<ContainerOutcome | null>({
    timeout,
    onTimeout: () => null,
    unanswered: refused,
  });

  return {
    answer: queries.answer,
    ask: (machine: MachineId, send: Parameters<typeof queries.ask>[1], count = 1) =>
      queries.ask(machine, send).pipe(
        Effect.map(
          (result): ContainerOutcome =>
            result ?? {
              changed: [],
              unconfirmed: count,
              problem:
                "FleetFrog couldn't confirm what changed. Check the containers before trying again.",
            },
        ),
      ),
  };
};

type Request = ContainerControl & { readonly expected?: readonly ContainerMember[] };

export class ContainerControls extends Context.Service<
  ContainerControls,
  {
    readonly services: Effect.Success<ReturnType<typeof makeServiceUpdates>>;
    readonly cleanup: Effect.Success<ReturnType<typeof makeContainerCleanup>>;
    readonly readings: PubSub.PubSub<void>;
    readonly run: (
      input: Request,
      owner: UserId,
      grant?: string,
    ) => Effect.Effect<ContainerOutcome, StorageError>;
    readonly answer: (answer: {
      machineId: MachineId;
      requestId: string;
      value: ContainerOutcome;
    }) => Effect.Effect<void>;
  }
>()("fleetfrog/ContainerControls") {
  static readonly layer = Layer.effect(this)(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const feed = yield* FleetFeed;
      const audit = yield* AuditLog;
      const sessions = yield* AgentSessions;

      const database = yield* Config.Redacted("FLEETFROG_DATABASE_URL").pipe(
        Config.withDefault(null),
      );

      const databaseHost = database ? URL.parse(Redacted.value(database))?.hostname : undefined;

      const queries = makeControlQueries();
      const services = makeControlQueries("12 minutes");

      const run = Effect.fn("ContainerControls.run")(function* (
        { machine: id, action, container, composeProject, expected }: Request,
        owner: UserId,
        grant?: string,
      ) {
        if ((container === undefined) === (composeProject === undefined)) {
          return refused("Choose one container ID or one Compose project.");
        }

        const machine = (yield* feed.current("admin")).machines.find((m) => m.id === id);
        const session = (yield* sessions.online).get(id);

        if (!machine || !session) {
          return refused("The machine is offline.");
        }

        const caps = session.capabilities;

        if (!caps.controlsContainers) {
          return refused("Update the agent to control containers.");
        }

        if (!reportsContainers(caps) || !caps.allowedTiers.includes("container-control")) {
          return refused(`Turn on ${quotedPermission("container-control")} on the machine first.`);
        }

        const [snapshot] = yield* readContainers(sql, [id]);

        if (
          !snapshot?.inventory ||
          inventoryStatus(machine, snapshot, yield* DateTime.now) !== "Ready" ||
          !snapshot.sampledAt ||
          DateTime.isLessThan(snapshot.sampledAt, session.since)
        ) {
          return refused("Wait for a current Docker reading and try again.");
        }

        const all = snapshot.inventory.containers;

        const selected = all.filter((c) =>
          container !== undefined ? c.id === container : !c.oneOff && c.project === composeProject,
        );

        const members = selected.map((c) => ({ id: c.id, name: c.name, state: c.state }));
        const [first, ...rest] = members;

        if (
          !first ||
          (container !== undefined && rest.length) ||
          (expected &&
            (expected.length !== members.length ||
              members.some(
                (m, i) =>
                  m.id !== expected[i]?.id ||
                  m.state !== expected[i].state ||
                  m.name !== expected[i].name,
              )))
        ) {
          return refused("The containers changed. Check the list and try again.");
        }

        const protectedIds = protectedContainers(all, hostname(), databaseHost);

        if (members.some((m) => protectedIds.has(m.id))) {
          return refused("FleetFrog needs this container. Manage it on the machine.");
        }

        if (selected.some((c) => c.replacement)) {
          return refused("Finish the service update before changing this container.");
        }

        if (!members.some((m) => affected(action, m))) {
          return refused("No containers are in the right state for this action.");
        }

        yield* audit.record(
          {
            _tag: "ContainerControlRequested",
            machineId: id,
            machineName: machineLabel(machine),
            action,
            target: composeProject === undefined ? first.name : "Compose project " + composeProject,
          },
          yield* audit.person(owner),
          grant,
        );

        return yield* queries.ask(
          id,
          (requestId) =>
            sessions.send(
              id,
              HubCommand.cases.ControlContainers.make({
                requestId,
                change: { action, project: composeProject ?? null, members: [first, ...rest] },
              }),
              session.since,
            ),
          members.length,
        );
      });

      return {
        cleanup: yield* makeContainerCleanup(queries, databaseHost),
        run,
        services: yield* makeServiceUpdates(services, databaseHost),
        answer: Effect.fn("ContainerControls.answer")(
          (input: Parameters<typeof queries.answer>[0]) =>
            queries.answer(input).pipe(Effect.andThen(services.answer(input))),
        ),
        readings: yield* PubSub.sliding<void>(1),
      };
    }),
  );
}
