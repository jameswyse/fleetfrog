import { randomUUID } from "node:crypto";

import { DateTime, Effect, Layer } from "effect";
import { SqlClient } from "effect/sql";
import { TestClock } from "effect/testing";
import { assert, test } from "ubqtest";

import {
  GithubCli,
  MachineId,
  type MachineInfo,
  type SystemUsage,
} from "@fleetfrog/protocol/domain/machine";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { TestDatabase } from "../persistence/testDatabase.ts";
import { MachineStore } from "./machineStore.ts";

const pairedAt = DateTime.makeUnsafe("1970-01-01T00:00:00.000Z");
const wrongAgentClock = DateTime.makeUnsafe("2001-01-01T00:00:00.000Z");

const info: MachineInfo = {
  hostname: "studio",
  prettyName: null,
  platform: "darwin",
  homeDirectory: "/Users/kit",
  agentVersion: "1.0.0",
  agentRuntime: "rust",
  githubCli: GithubCli.cases.Unavailable.make({ reason: "" }),
  system: {
    os: "macOS 26.1",
    model: null,
    kind: null,
    hypervisor: null,
    architecture: "arm64",
    cpu: { model: "Apple M4", cores: 10 },
    memoryBytes: 64,
    bootedAt: pairedAt,
    versions: { node: null, git: null },
  },
};

const usage: SystemUsage = {
  cpuUsedShare: 0.5,
  disk: { totalBytes: 100, freeBytes: 15, purgeableBytes: 10 },
  memoryUsedBytes: 16,
  loadAverage: [1, 2, 3],
  sampledAt: wrongAgentClock,
};

test(
  "a usage report adds one reading at the hub's time and drops only that machine's readings past 7 days",
  testEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const machines = yield* MachineStore;
      const reporting = MachineId.make(randomUUID());
      const quiet = MachineId.make(randomUUID());

      for (const id of [reporting, quiet]) {
        yield* machines.create({
          id,
          tokenHash: id,
          info,
          discoveryRoots: [],
          pairedAt,
        });
        yield* machines.recordUsage({ machineId: id, usage });
      }

      yield* TestClock.adjust({ days: 7, minutes: 1 });
      const latest = { ...usage, cpuUsedShare: null };
      yield* machines.recordUsage({ machineId: reporting, usage });
      yield* machines.recordUsage({ machineId: reporting, usage: latest });

      const readings =
        yield* sql`select machine_id, extract(epoch from at)::int as seconds, cpu, memory, disk
          from machine_readings order by at`;

      assert.deepEqual(readings, [
        { machine_id: quiet, seconds: 0, cpu: 0.5, memory: 0.25, disk: 0.75 },
        { machine_id: reporting, seconds: 604_860, cpu: 0.5, memory: 0.25, disk: 0.75 },
      ]);
      assert.deepEqual((yield* machines.find(reporting)).usage, latest);
    }).pipe(Effect.provide(MachineStore.layer.pipe(Layer.provideMerge(TestDatabase)))),
  ),
);
