import { Effect, Exit, Queue } from "effect";
import { HtmlLocator } from "effect/ui/html/testing";
import { Story, Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { playWithToasts } from "#/ui/testToasts.ts";
import { AgentNotUpdatable } from "@fleetfrog/protocol/dashboard/rpcs";
import { StorageUnavailable } from "@fleetfrog/protocol/domain/storageUnavailable";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { UpdateAgents, UpdateAllAgents, UpdateAllAgentsMessage } from "./AgentUpdate.ts";
import { offline, machine, fleet, controlledHub, unconfirmed } from "./testFleet.ts";

test("a fleet update skips disconnected machines", () => {
  const story = Story.start(UpdateAllAgents, { fleet: { ...fleet, machines: [machine, offline] } })
    .send(UpdateAllAgentsMessage.RequestedUpdateAll())
    .expectExact(UpdateAgents.make({ machineIds: [machine.id] }))
    .resolve(UpdateAgents, UpdateAllAgentsMessage.SucceededUpdateAgents());

  assert.equal(story.model.pending, false);
});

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
