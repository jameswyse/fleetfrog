import { randomUUID } from "node:crypto";

import { Effect, Layer } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { testEffect } from "@fleetfrog/testing/effectTest";

import { MachineStore } from "../../machines/machineStore.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const cases = [
  ["laptop", { _tag: "Device", name: "laptop" }],
  ["mac-mini", { _tag: "Device", name: "mini-pc" }],
  ["linux", { _tag: "Logo", name: "linux" }],
  [null, null],
] as const;

const info = JSON.stringify({
  hostname: "studio",
  prettyName: null,
  platform: "linux",
  homeDirectory: "/home/dev",
  agentVersion: "1.0.0",
  agentRuntime: "rust",
  githubCli: { _tag: "Unavailable", reason: "" },
  system: null,
});

const machinesWithKinds = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  for (const [index, [kind]] of cases.entries()) {
    const id = randomUUID();
    yield* sql`insert into machines (id, token_hash, info_json, discovery_roots_json, paired_at, custom_kind)
      values (${id}, ${id}, ${info}, '[]', ${`2026-01-0${index + 1}T00:00:00.000Z`}, ${kind})`;
  }
});

test(
  "an upgrade turns each chosen machine kind into the matching icon",
  testEffect(() =>
    Effect.gen(function* () {
      const machines = yield* MachineStore.use(({ all }) => all);

      assert.deepEqual(
        machines.map(({ customIcon }) => customIcon),
        cases.map(([, icon]) => icon),
      );
    }).pipe(
      Effect.provide(
        MachineStore.layer.pipe(
          Layer.provide(upgradedTestDatabase("0018_machineIcons", machinesWithKinds)),
        ),
      ),
    ),
  ),
);
