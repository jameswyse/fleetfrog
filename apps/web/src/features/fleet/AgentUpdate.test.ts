import { DateTime, Effect, Exit, Queue } from "effect";
import { HtmlLocator } from "effect/ui/html/testing";
import { Story, Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { playWithToasts } from "#/ui/testToasts.ts";
import { AgentNotUpdatable } from "@fleetfrog/protocol/dashboard/rpcs";
import { StorageUnavailable } from "@fleetfrog/protocol/domain/storageUnavailable";
import { testEffect } from "@fleetfrog/testing/effectTest";

import {
  AgentUpdate,
  describeAgentUpdate,
  UpdateAgents,
  UpdateAllAgents,
  UpdateAllAgentsMessage,
} from "./AgentUpdate.ts";
import { offline, machine, fleet, controlledHub, unconfirmed } from "./testFleet.ts";

import type { Machine } from "@fleetfrog/protocol/domain/fleet";

test("an older agent has no update notice until its download is available", () => {
  assert.equal(describeAgentUpdate({ ...machine, waitingForRelease: true }, fleet), null);
  assert.equal(describeAgentUpdate(machine, fleet)?.state, "available");
});

test("a fleet update skips disconnected machines", () => {
  const story = Story.start(UpdateAllAgents, { fleet: { ...fleet, machines: [machine, offline] } })
    .send(UpdateAllAgentsMessage.RequestedUpdateAll())
    .expectExact(UpdateAgents.make({ machineIds: [machine.id] }))
    .resolve(UpdateAgents, UpdateAllAgentsMessage.SucceededUpdateAgents());

  assert.equal(story.model.pending, false);
});

test("a retry is promised only while the machine still allows updates", () => {
  const stateWhen = (allowedTiers: ReadonlyArray<"update" | "git">) => {
    assert(machine.connection._tag === "Online");

    const failedOnce: Machine = {
      ...machine,
      connection: {
        ...machine.connection,
        capabilities: { ...machine.connection.capabilities, allowedTiers },
      },
      update: {
        _tag: "Failed",
        version: fleet.hubVersion,
        failures: 1,
        message: "Disk full.",
        at: DateTime.makeUnsafe(0),
      },
    };

    return describeAgentUpdate(failedOnce, {
      ...fleet,
      automation: { ...fleet.automation, updateAgents: true },
    })?.state;
  };

  assert.equal(stateWhen(["git", "update"]), "retrying");
  assert.equal(stateWhen(["git"]), "blocked");
});

test(
  "an update requested before the download arrives says when to retry",
  testEffect(() =>
    Effect.gen(function* () {
      const { hub, sent, write } = yield* controlledHub;
      yield* Effect.gen(function* () {
        const play = yield* playWithToasts((h) => UpdateAllAgents(h, { props: { fleet } }));
        yield* play.click(HtmlLocator.role("button", { name: /Update 1 agent/ }));
        const request = yield* Queue.take(sent);
        yield* write({
          _tag: "Exit",
          clientId: 0,
          requestId: request.id,
          exit: Exit.fail(
            new AgentNotUpdatable({ machineId: machine.id, pendingRelease: fleet.hubVersion }),
          ),
        });
        yield* TestHost.settle;
        assert(
          play.root.query(
            Locator.text(
              `The agent download for FleetFrog ${fleet.hubVersion} isn't available yet. Try again after it's released.`,
            ),
          ),
        );
      }).pipe(Effect.provide(hub));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a storage failure in a batch takes precedence over a known agent refusal",
  testEffect(() =>
    Effect.gen(function* () {
      const { hub, sent, write } = yield* controlledHub;
      yield* Effect.gen(function* () {
        const play = yield* playWithToasts((h) =>
          UpdateAllAgents(h, {
            props: {
              fleet: { ...fleet, machines: [machine, { ...machine, id: offline.id }] },
            },
          }),
        );

        yield* play.click(HtmlLocator.role("button", { name: /Update 2 agents/ }));
        const first = yield* Queue.take(sent);
        const second = yield* Queue.take(sent);
        yield* write({
          _tag: "Exit",
          clientId: 0,
          requestId: first.id,
          exit: Exit.fail(new AgentNotUpdatable({ machineId: machine.id })),
        });
        yield* write({
          _tag: "Exit",
          clientId: 0,
          requestId: second.id,
          exit: Exit.fail(new StorageUnavailable()),
        });
        yield* TestHost.settle;
        assert(play.root.query(Locator.text(unconfirmed)));
      }).pipe(Effect.provide(hub));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a local rollback is visible even if the hub cannot retry it",
  testEffect(() =>
    Effect.gen(function* () {
      assert(machine.connection._tag === "Online");

      const restricted: Machine = {
        ...machine,
        connection: {
          ...machine.connection,
          capabilities: { ...machine.connection.capabilities, allowedTiers: ["git"] },
        },
        update: {
          _tag: "Failed",
          version: fleet.hubVersion,
          failures: 1,
          message: "Kept the previous version.",
          rolledBack: true,
          at: DateTime.makeUnsafe(0),
        },
      };

      const { hub } = yield* controlledHub;
      yield* Effect.gen(function* () {
        const play = yield* playWithToasts((h) =>
          AgentUpdate(h, { props: { fleet, machine: restricted } }),
        );

        assert(play.root.query(Locator.text("Kept the previous version")));
        assert(play.root.query(Locator.text("fleetfrog update")));
      }).pipe(Effect.provide(hub));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);
