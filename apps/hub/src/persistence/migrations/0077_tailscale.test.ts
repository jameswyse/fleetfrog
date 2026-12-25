import { randomUUID } from "node:crypto";

import { DateTime, Effect, Layer, Schema, SubscriptionRef } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { MachineId, MachineInfo } from "@fleetfrog/protocol/domain/machine";
import { TailscaleNodeId } from "@fleetfrog/protocol/domain/tailscale";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { demoMachines } from "../../demo/demoFleetData.ts";
import { machineInfo, sampleUsage } from "../../demo/demoWorld.ts";
import { MachineStore } from "../../machines/machineStore.ts";
import { TailscaleStore } from "../../tailscale/tailscaleStore.ts";
import { JsonColumn } from "../database.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const machineId = MachineId.make(randomUUID());
const pairedAt = DateTime.makeUnsafe("2026-12-01T00:00:00.000Z");
const [spec] = demoMachines;
assert(spec);

const upgrade = upgradedTestDatabase(
  "0077_tailscale",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;

    yield* sql`insert into settings (id) values (1)`;
    yield* sql`insert into machines ${sql.insert({
      id: machineId,
      token_hash: "fixture",
      info_json: yield* Schema.encodeEffect(JsonColumn(MachineInfo))(
        machineInfo(spec, pairedAt, "1.2.0"),
      ),
      discovery_roots_json: "[]",
      paired_at: DateTime.formatIso(pairedAt),
      has_repositories: true,
      has_sessions: true,
    })}`;
  }),
);

const connection = TailscaleStore.use((store) => SubscriptionRef.get(store.connection)).pipe(
  Effect.provide(TailscaleStore.layer),
);

test(
  "a machine paired before the upgrade gains its Tailscale device, and the connection is kept",
  liveEffect(() =>
    Effect.gen(function* () {
      const machines = yield* MachineStore;
      const tailscaleNode = TailscaleNodeId.make("ngreenhouseCNTRL");

      const settings = {
        clientSecret: "tskey-client-kSeed1CNTRL-seedseedseed",
        ignored: [TailscaleNodeId.make("nshedCNTRL")],
      };

      assert.equal(yield* connection, null);
      assert.equal((yield* machines.find(machineId)).tailscaleNode, null);

      yield* machines.recordUsage({ machineId, usage: sampleUsage(spec, pairedAt), tailscaleNode });

      yield* TailscaleStore.use((store) =>
        store.save(
          () => settings,
          () => Effect.void,
        ),
      ).pipe(Effect.provide(TailscaleStore.layer));

      assert.deepEqual(yield* connection, settings);
      assert.equal((yield* machines.find(machineId)).tailscaleNode, tailscaleNode);
    }).pipe(Effect.provide(MachineStore.layer.pipe(Layer.provideMerge(upgrade)))),
  ),
);
