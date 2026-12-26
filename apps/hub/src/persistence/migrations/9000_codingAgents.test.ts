import { randomUUID } from "node:crypto";

import { Effect, Layer } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { CodingAgentProgram } from "@fleetfrog/protocol/domain/codingAgent";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { MachineStore } from "../../machines/machineStore.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const machineId = MachineId.make(randomUUID());

const info = {
  hostname: "orchard",
  prettyName: null,
  platform: "linux",
  homeDirectory: "/home/robin",
  agentVersion: "1.2.0",
  agentRuntime: "rust",
  system: null,
  githubCli: { _tag: "Unavailable", reason: "NotInstalled" },
};

const upgrade = upgradedTestDatabase(
  "9000_codingAgents",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;

    yield* sql`insert into machines ${sql.insert({
      id: machineId,
      token_hash: machineId,
      info_json: JSON.stringify(info),
      discovery_roots_json: "[]",
      paired_at: "2026-01-01T00:00:00.000Z",
    })}`;
  }),
);

test(
  "a machine paired before the upgrade has unknown coding agents until its agent reports them",
  testEffect(() =>
    Effect.gen(function* () {
      const { find, recordCodingAgents } = yield* MachineStore;
      const { Installed, NotInstalled } = CodingAgentProgram.cases;

      const programs = [
        Installed.make({ tool: "codex", version: "0.180.0" }),
        Installed.make({ tool: "kimi-code", version: null }),
        NotInstalled.make({ tool: "pi" }),
      ];

      assert.equal((yield* find(machineId)).codingAgents, null);
      assert.equal(yield* recordCodingAgents({ machineId, programs }), true);
      assert.equal(yield* recordCodingAgents({ machineId, programs }), false);
      assert.deepEqual((yield* find(machineId)).codingAgents, programs);
    }).pipe(Effect.provide(MachineStore.layer.pipe(Layer.provideMerge(upgrade)))),
  ),
);
