import { DateTime } from "effect";
import { assert, describe, test } from "ubqtest";

import {
  agentBehindHub,
  agentsToUpdate,
  canUpdateAgent,
  compareVersions,
  replacedByHand,
} from "./agentUpdate.ts";
import { Connection } from "./fleet.ts";

import type { AgentCapabilities } from "./action.ts";

describe("compareVersions", () => {
  test("orders versions by each number rather than as text", () => {
    assert.lessThan(compareVersions("0.1.10", "0.2.0"), 0);
    assert.greaterThan(compareVersions("0.10.0", "0.9.9"), 0);
    assert.greaterThan(compareVersions("1.0.0", "0.99.99"), 0);
    assert.equal(compareVersions("0.1.0", "0.1.0"), 0);
  });
});

describe("canUpdateAgent", () => {
  const machine = (capabilities: Partial<AgentCapabilities>) => ({
    info: { agentVersion: "0.1.0" },
    connection: Connection.cases.Online.make({
      since: DateTime.makeUnsafe("2026-09-28T00:00:00Z"),
      capabilities: {
        allowedTiers: ["update"],
        policyReadable: true,
        updatesItself: true,
        ...capabilities,
      },
    }),
    update: null,
    purpose: null,
    links: [],
    features: { repositories: true, sessions: true },
    sessionCollection: [],
    t3CodeVersion: null,
    codingAgents: null,
    tailscale: null,
  });

  test("needs an older agent that can update itself and whose owner allows it", () => {
    assert.equal(canUpdateAgent(machine({}), "0.2.0"), true);
    assert.equal(canUpdateAgent(machine({}), "0.1.0"), false);
    assert.equal(canUpdateAgent(machine({ allowedTiers: ["git"] }), "0.2.0"), false);
    assert.equal(canUpdateAgent(machine({ updatesItself: false }), "0.2.0"), false);
  });

  test("an agent without updates is replaced by hand and never counted as out of date", () => {
    const experimental = { ...machine({}), info: { agentVersion: "0.1.0", supports: [] } };

    assert.equal(agentBehindHub(experimental, "0.2.0"), false);
    assert.equal(canUpdateAgent(experimental, "0.2.0"), false);
    assert.deepEqual(agentsToUpdate({ machines: [experimental], hubVersion: "0.2.0" }), []);
    assert.equal(replacedByHand(experimental, "0.2.0"), true);
    assert.equal(replacedByHand(experimental, "0.1.0"), false);
    assert.equal(replacedByHand(machine({}), "0.2.0"), false);
  });
});
