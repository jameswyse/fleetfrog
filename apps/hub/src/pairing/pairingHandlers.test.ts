import { randomUUID } from "node:crypto";

import { DateTime, Effect, Layer, Option, Stream } from "effect";
import { RpcTest } from "effect/rpc";
import { SqlClient } from "effect/sql";
import { TestClock } from "effect/testing";
import { assert, test } from "ubqtest";

import { GithubCli, type ReportedMachineInfo } from "@fleetfrog/protocol/domain/machine";
import { UserId } from "@fleetfrog/protocol/domain/user";
import { PairingRpcs } from "@fleetfrog/protocol/pairing/rpcs";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { AgentSessions } from "../agents/agentSessions.ts";
import { StoredServices } from "../hubServices.ts";
import { MachineStore } from "../machines/machineStore.ts";
import { TestDatabase } from "../persistence/testDatabase.ts";
import { configuredStore } from "../projects/projectStore.ts";
import { testHubConfig } from "../testHubConfig.ts";
import { hashAgentToken } from "./agentTokens.ts";
import { PairingHandlers } from "./pairingHandlers.ts";
import { PairingOffers, type PairingTarget } from "./pairingOffers.ts";

const services = PairingHandlers.pipe(
  Layer.provideMerge(StoredServices),
  Layer.provideMerge(configuredStore),
  Layer.provideMerge(TestDatabase),
  Layer.provideMerge(testHubConfig({ agentTls: "none" })),
);

const info: ReportedMachineInfo = {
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
    bootedAt: DateTime.makeUnsafe(0),
    versions: { git: null },
  },
};

const pair = Effect.fnUntraced(function* (
  target: PairingTarget,
  reported: ReportedMachineInfo = info,
) {
  const offers = yield* PairingOffers;
  const pairing = yield* RpcTest.makeClient(PairingRpcs);
  const { code } = yield* offers.create(target);

  return yield* pairing.Pair({ code, info: reported, suggestedRoots: ["/suggested"] });
});

const addUser = Effect.fnUntraced(function* (name: string) {
  const sql = yield* SqlClient.SqlClient;
  const id = UserId.make(randomUUID());

  yield* sql`insert into users ${sql.insert({
    id,
    email: `${name}@example.test`,
    display_name: name,
    role: "admin",
    created_at: "2026-01-01T00:00:00.000Z",
  })}`;

  return id;
});

test(
  "a machine that pairs again keeps its place and gets a new token",
  testEffect(() =>
    Effect.gen(function* () {
      const machines = yield* MachineStore;
      const owner = yield* addUser("owner");

      const first = yield* pair({
        kind: "NewMachine",
        createdBy: owner,
        settings: { purpose: "server", features: { repositories: true, sessions: false } },
      });

      const { machineId } = first;
      yield* machines.rename({ machineId, customName: "Kit's Mac" });
      yield* machines.setDiscoveryRoots({ machineId, roots: ["/chosen"] });
      const before = yield* machines.find(machineId);

      assert.match(before, {
        purpose: "server",
        features: { repositories: true, sessions: false },
      });

      yield* TestClock.adjust("1 minute");
      const second = yield* pair({ kind: "KnownMachine", machineId, createdBy: null });

      const known = yield* machines.all;
      assert.equal(second.machineId, machineId);
      assert.deepEqual(known, [{ ...before, pairedAt: yield* DateTime.now }]);
      assert.deepEqual(
        yield* machines.findIdByTokenHash(hashAgentToken(second.token)),
        Option.some(machineId),
      );
      assert.deepEqual(
        yield* machines.findIdByTokenHash(hashAgentToken(first.token)),
        Option.none(),
      );
    }).pipe(Effect.scoped, Effect.provide(services)),
  ),
);

test(
  "a machine replaced by one that can't send repos or sessions keeps them off once it can",
  testEffect(() =>
    Effect.gen(function* () {
      const machines = yield* MachineStore;
      const features = { repositories: true, sessions: true };

      const { machineId } = yield* pair({
        kind: "NewMachine",
        createdBy: null,
        settings: { purpose: null, features },
      });

      const again = { kind: "KnownMachine", machineId, createdBy: null } as const;
      yield* pair(again);
      assert.deepEqual((yield* machines.find(machineId)).features, features);

      const windows = { ...info, platform: "windows" as const, supports: ["updates"] };
      yield* pair(again, windows);
      yield* machines.recordConnection({
        machineId,
        info: { ...windows, supports: ["updates", "repositories", "sessions"] },
      });

      assert.deepEqual((yield* machines.find(machineId)).features, {
        repositories: false,
        sessions: false,
      });
    }).pipe(Effect.scoped, Effect.provide(services)),
  ),
);

test(
  "pairing a machine again ends the connection made with its old token",
  testEffect(() =>
    Effect.gen(function* () {
      const sessions = yield* AgentSessions;

      const { machineId } = yield* pair({
        kind: "NewMachine",
        createdBy: null,
        settings: { purpose: null, features: { repositories: true, sessions: true } },
      });

      const commands = yield* sessions.connect({
        machineId,
        capabilities: { allowedTiers: [], policyReadable: true, updatesItself: false },
      });

      yield* pair({ kind: "KnownMachine", machineId, createdBy: null });
      yield* Stream.runDrain(commands);

      assert(!(yield* sessions.online).has(machineId));
    }).pipe(Effect.scoped, Effect.provide(services)),
  ),
);

test(
  "a code for a machine that has since been removed pairs nothing",
  testEffect(() =>
    Effect.gen(function* () {
      const machines = yield* MachineStore;

      const { machineId } = yield* pair({
        kind: "NewMachine",
        createdBy: null,
        settings: { purpose: null, features: { repositories: true, sessions: true } },
      });

      yield* machines.remove(machineId);

      const refused = yield* Effect.flip(
        pair({ kind: "KnownMachine", machineId, createdBy: null }),
      );

      assert.equal(refused._tag, "InvalidPairingCode");
      assert.deepEqual(yield* machines.all, []);
    }).pipe(Effect.scoped, Effect.provide(services)),
  ),
);
