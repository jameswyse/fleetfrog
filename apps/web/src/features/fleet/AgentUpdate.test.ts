import { Story } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { UpdateAgents, UpdateAllAgents, UpdateAllAgentsMessage } from "./AgentUpdate.ts";
import { offline, machine, fleet } from "./testFleet.ts";

test("a fleet update skips disconnected machines", () => {
  const story = Story.start(UpdateAllAgents, { fleet: { ...fleet, machines: [machine, offline] } })
    .send(UpdateAllAgentsMessage.RequestedUpdateAll())
    .expectExact(UpdateAgents.make({ machineIds: [machine.id] }))
    .resolve(UpdateAgents, UpdateAllAgentsMessage.SucceededUpdateAgents());

  assert.equal(story.model.pending, false);
});
