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
import { UserId } from "@fleetfrog/protocol/domain/user";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { TestDatabase } from "../persistence/testDatabase.ts";
import { sharesSessions } from "./machineFeatures.ts";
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
    versions: { git: null },
  },
};

const usage: SystemUsage = {
  cpuUsedShare: 0.5,
  disks: [{ name: "/", holdsHome: true, totalBytes: 100, freeBytes: 15, purgeableBytes: 10 }],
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
          owner: null,
          purpose: null,
          features: { repositories: true, sessions: true },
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
        yield* sql`select machine_id, extract(epoch from at)::int as seconds, cpu, memory, disks_json
          from machine_readings order by at`;

      assert.deepEqual(readings, [
        { machine_id: quiet, seconds: 0, cpu: 0.5, memory: 0.25, disks_json: '{"/":75}' },
        { machine_id: reporting, seconds: 604_860, cpu: 0.5, memory: 0.25, disks_json: '{"/":75}' },
      ]);
      assert.deepEqual((yield* machines.find(reporting)).usage, latest);
    }).pipe(Effect.provide(MachineStore.layer.pipe(Layer.provideMerge(TestDatabase)))),
  ),
);

test(
  "reconnecting clears only the previous process count even if the agent clock is ahead",
  testEffect(() =>
    Effect.gen(function* () {
      const machines = yield* MachineStore;
      const machineId = MachineId.make(randomUUID());

      yield* machines.create({
        owner: null,
        purpose: null,
        features: { repositories: true, sessions: true },
        id: machineId,
        tokenHash: machineId,
        info,
        discoveryRoots: [],
        pairedAt,
      });
      yield* machines.recordUsage({ machineId, usage: { ...usage, runningCodingAgents: 2 } });
      assert.equal((yield* machines.find(machineId)).usage?.runningCodingAgents, 2);

      yield* machines.recordConnection({ machineId, info });
      assert.deepEqual((yield* machines.find(machineId)).usage, usage);

      yield* machines.recordUsage({
        machineId,
        usage: { ...usage, runningCodingAgents: 0, sampledAt: pairedAt },
      });
      assert.equal((yield* machines.find(machineId)).usage?.runningCodingAgents, 0);
    }).pipe(Effect.provide(MachineStore.layer.pipe(Layer.provideMerge(TestDatabase)))),
  ),
);

test(
  "GPU use, network speed and temperature are averaged over the reports that had them",
  testEffect(() =>
    Effect.gen(function* () {
      const machines = yield* MachineStore;
      const machineId = MachineId.make(randomUUID());

      const reports = [
        {
          networkSpeed: { receivedBytesPerSecond: 3_000_000, sentBytesPerSecond: 0 },
          cpuCelsius: 40,
          gpuUsedShare: 0,
        },
        {
          networkSpeed: { receivedBytesPerSecond: 1_000_000, sentBytesPerSecond: 500 },
          cpuCelsius: 50,
          gpuUsedShare: 0.75,
        },
        {},
      ];

      yield* machines.create({
        owner: null,
        purpose: null,
        features: { repositories: true, sessions: true },
        id: machineId,
        tokenHash: machineId,
        info,
        discoveryRoots: [],
        pairedAt,
      });

      for (const reported of reports) {
        yield* machines.recordUsage({ machineId, usage: { ...usage, ...reported } });
        yield* TestClock.adjust({ minutes: 1 });
      }

      const day = yield* machines.readings({ machineId, range: "day" });
      const hour = yield* machines.readings({ machineId, range: "hour" });

      assert.deepEqual(
        day.readings.map(({ network, cpuCelsius }) => ({ network, cpuCelsius })),
        [
          {
            network: { receivedBytesPerSecond: 2_000_000, sentBytesPerSecond: 250 },
            cpuCelsius: 45,
          },
        ],
      );
      const week = yield* machines.readings({ machineId, range: "week" });
      assert.deepEqual(
        hour.readings.map(({ gpu }) => gpu),
        [0, 0.75, null],
      );
      assert.deepEqual(
        day.readings.map(({ gpu }) => gpu),
        [0.375],
      );
      assert.deepEqual(
        week.readings.map(({ gpu }) => gpu),
        [0.375],
      );
      assert.equal(hour.readings.at(-1)?.network, null);
      assert.equal(hour.readings.at(-1)?.cpuCelsius, null);
    }).pipe(Effect.provide(MachineStore.layer.pipe(Layer.provideMerge(TestDatabase)))),
  ),
);

test(
  "readings are averaged over each step of the range, leaving out the time without any",
  testEffect(() =>
    Effect.gen(function* () {
      const machines = yield* MachineStore;
      const machineId = MachineId.make(randomUUID());

      const report = (cpuUsedShare: number | null) =>
        machines.recordUsage({ machineId, usage: { ...usage, cpuUsedShare } });

      yield* machines.create({
        owner: null,
        purpose: null,
        features: { repositories: true, sessions: true },
        id: machineId,
        tokenHash: machineId,
        info,
        discoveryRoots: [],
        pairedAt,
      });
      yield* report(1);
      yield* TestClock.adjust({ hours: 23, minutes: 1 });
      yield* report(0.25);
      yield* TestClock.adjust({ minutes: 1 });
      yield* report(0.75);
      yield* TestClock.adjust({ minutes: 38 });
      yield* report(null);

      const day = yield* machines.readings({ machineId, range: "day" });

      const shown = day.readings.map(({ at, cpu, memory }) => [
        DateTime.formatIso(at),
        cpu,
        memory,
      ]);

      assert.equal(DateTime.formatIso(day.until), "1970-01-01T23:40:00.000Z");
      assert.deepEqual(shown, [
        ["1970-01-01T00:00:00.000Z", 1, 0.25],
        ["1970-01-01T23:00:00.000Z", 0.5, 0.25],
        ["1970-01-01T23:40:00.000Z", null, 0.25],
      ]);
      assert.equal((yield* machines.readings({ machineId, range: "hour" })).readings.length, 3);
    }).pipe(Effect.provide(MachineStore.layer.pipe(Layer.provideMerge(TestDatabase)))),
  ),
);

test(
  "each disk's used space is averaged by the hour, whichever disk the machine shows in Fleet",
  testEffect(() =>
    Effect.gen(function* () {
      const machines = yield* MachineStore;
      const machineId = MachineId.make(randomUUID());
      const crates = { name: "crates", holdsHome: false, totalBytes: 900, purgeableBytes: 0 };

      const report = (cratesFree: number | null) =>
        machines.recordUsage({
          machineId,
          usage: {
            ...usage,
            disks:
              cratesFree === null
                ? usage.disks
                : [...usage.disks, { ...crates, freeBytes: cratesFree }],
          },
        });

      yield* machines.create({
        owner: null,
        purpose: null,
        features: { repositories: true, sessions: true },
        id: machineId,
        tokenHash: machineId,
        info,
        discoveryRoots: [],
        pairedAt,
      });
      yield* report(900);
      yield* TestClock.adjust({ days: 1 });
      yield* machines.setDiskFigure({ machineId, figure: { _tag: "OneDisk", name: "crates" } });
      yield* report(700);
      yield* TestClock.adjust({ minutes: 1 });
      yield* report(500);
      yield* TestClock.adjust({ hours: 1 });
      yield* report(null);

      const shown = (yield* machines.diskReadings(machineId)).map(({ name, readings }) => [
        name,
        readings.map(({ at, usedBytes }) => [DateTime.formatIso(at), usedBytes]),
      ]);

      assert.deepEqual(shown, [
        [
          "/",
          [
            ["1970-01-01T00:00:00.000Z", 75],
            ["1970-01-02T00:00:00.000Z", 75],
            ["1970-01-02T01:00:00.000Z", 75],
          ],
        ],
        [
          "crates",
          [
            ["1970-01-01T00:00:00.000Z", 0],
            ["1970-01-02T00:00:00.000Z", 300],
          ],
        ],
      ]);
    }).pipe(Effect.provide(MachineStore.layer.pipe(Layer.provideMerge(TestDatabase)))),
  ),
);

test(
  "a machine paired with a deleted account's code belongs to nobody",
  testEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const admin = UserId.make(randomUUID());
      const machines = yield* MachineStore;
      yield* sql`insert into users(id,email,display_name,role,created_at)
        values (${admin},'admin@example.test','Admin','admin','2026-01-01T00:00:00.000Z')`;

      for (const [tokenHash, owner] of [
        ["shed", UserId.make(randomUUID())],
        ["barn", null],
      ] as const) {
        yield* machines.create({
          owner,
          purpose: null,
          features: { repositories: true, sessions: true },
          id: MachineId.make(randomUUID()),
          tokenHash,
          info,
          discoveryRoots: [],
          pairedAt,
        });
      }

      assert.deepEqual(yield* sql`select token_hash,owner from machines order by token_hash`, [
        { token_hash: "barn", owner: admin },
        { token_hash: "shed", owner: null },
      ]);
    }).pipe(Effect.provide(MachineStore.layer.pipe(Layer.provideMerge(TestDatabase)))),
  ),
);

test(
  "scans that found nothing move a machine's last scan at most every 30 seconds",
  testEffect(() =>
    Effect.gen(function* () {
      const machines = yield* MachineStore;
      const machineId = MachineId.make(randomUUID());

      yield* machines.create({
        owner: null,
        purpose: null,
        features: { repositories: true, sessions: true },
        id: machineId,
        tokenHash: machineId,
        info,
        discoveryRoots: [],
        pairedAt,
      });

      const scan = (seconds: number) =>
        machines.recordQuietScan({
          machineId,
          completedAt: DateTime.addDuration(wrongAgentClock, `${seconds} seconds`),
        });

      assert.deepEqual(yield* Effect.forEach([100, 110, 129, 131, 5], scan), [
        true,
        false,
        false,
        true,
        true,
      ]);
      assert.deepEqual(
        (yield* machines.find(machineId)).lastStatusAt,
        DateTime.addDuration(wrongAgentClock, "5 seconds"),
      );
    }).pipe(Effect.provide(MachineStore.layer.pipe(Layer.provideMerge(TestDatabase)))),
  ),
);

test(
  "a machine keeps the features someone chose while its agent doesn't support them",
  testEffect(() =>
    Effect.gen(function* () {
      const machines = yield* MachineStore;
      const sql = yield* SqlClient.SqlClient;
      const machineId = MachineId.make(randomUUID());

      const features = Effect.gen(function* () {
        const [row] = yield* sql`select ${sharesSessions(sql, "machines")} as shares
          from machines where id = ${machineId}`;

        const machine = yield* machines.find(machineId);

        assert.deepEqual(row, { shares: machine.features.sessions });

        return machine.features;
      });

      yield* machines.create({
        owner: null,
        purpose: null,
        features: { repositories: true, sessions: true },
        id: machineId,
        tokenHash: machineId,
        info,
        discoveryRoots: [],
        pairedAt,
      });
      assert.deepEqual(yield* features, { repositories: true, sessions: true });

      yield* machines.recordConnection({ machineId, info: { ...info, supports: ["sessions"] } });
      assert.deepEqual(yield* features, { repositories: false, sessions: true });

      yield* machines.recordConnection({ machineId, info: { ...info, supports: [] } });
      assert.deepEqual(yield* features, { repositories: false, sessions: false });

      yield* machines.recordConnection({
        machineId,
        info: { ...info, supports: ["repositories", "sessions"] },
      });
      assert.deepEqual(yield* features, { repositories: true, sessions: true });

      yield* machines.setFeature({ machineId, feature: "sessions", enabled: false });
      assert.deepEqual(yield* features, { repositories: true, sessions: false });
    }).pipe(Effect.provide(MachineStore.layer.pipe(Layer.provideMerge(TestDatabase)))),
  ),
);

test(
  "pairing leaves off the features the agent doesn't support",
  testEffect(() =>
    Effect.gen(function* () {
      const machines = yield* MachineStore;
      const machineId = MachineId.make(randomUUID());

      yield* machines.create({
        owner: null,
        purpose: null,
        features: { repositories: true, sessions: true },
        id: machineId,
        tokenHash: machineId,
        info: { ...info, supports: [] },
        discoveryRoots: [],
        pairedAt,
      });
      yield* machines.recordConnection({ machineId, info });
      assert.deepEqual((yield* machines.find(machineId)).features, {
        repositories: false,
        sessions: false,
      });
    }).pipe(Effect.provide(MachineStore.layer.pipe(Layer.provideMerge(TestDatabase)))),
  ),
);
