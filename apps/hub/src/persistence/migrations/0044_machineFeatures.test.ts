import { Effect, Layer } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { MachineStore } from "../../machines/machineStore.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const shed = MachineId.make("aaaaaaaa-0000-4000-8000-000000000000");

const info = {
  hostname: "shed",
  prettyName: null,
  platform: "linux",
  homeDirectory: "/home/kit",
  agentVersion: "1.0.0",
  agentRuntime: "rust",
  githubCli: { _tag: "Unavailable", reason: "" },
  system: null,
};

const upgrade = upgradedTestDatabase(
  "0044_machineFeatures",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;

    yield* sql`insert into machines (id,token_hash,info_json,discovery_roots_json,paired_at)
      values (${shed},'paired',${JSON.stringify(info)},'["~/Code"]','2026-01-01T00:00:00.000Z')`;
  }),
);

test(
  "a machine paired before the upgrade keeps both features and has no purpose",
  testEffect(() =>
    Effect.gen(function* () {
      const machine = yield* MachineStore.use((machines) => machines.find(shed));

      assert.deepEqual(
        {
          purpose: machine.purpose,
          features: machine.features,
          discoveryRoots: machine.discoveryRoots,
        },
        {
          purpose: null,
          features: { repositories: true, sessions: true },
          discoveryRoots: ["~/Code"],
        },
      );
    }).pipe(Effect.provide(MachineStore.layer.pipe(Layer.provideMerge(upgrade)))),
  ),
);
