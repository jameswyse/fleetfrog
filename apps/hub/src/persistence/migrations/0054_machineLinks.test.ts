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
  "0054_machineLinks",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;

    yield* sql`insert into machines (id,token_hash,info_json,discovery_roots_json,paired_at,purpose)
      values (${shed},'paired',${JSON.stringify(info)},'[]','2026-01-01T00:00:00.000Z','server')`;
  }),
);

test(
  "a machine paired before the upgrade has no links and can be given some",
  testEffect(() =>
    Effect.gen(function* () {
      const machines = yield* MachineStore;
      const links = [{ name: "Runbook", address: "https://wiki.example.test/shed" }];
      const before = yield* machines.find(shed);
      yield* machines.setLinks({ machineId: shed, links });
      const after = yield* machines.find(shed);

      assert.deepEqual([before.purpose, before.links, after.links], ["server", [], links]);
    }).pipe(Effect.provide(MachineStore.layer.pipe(Layer.provideMerge(upgrade)))),
  ),
);
