import { randomUUID } from "node:crypto";

import { DateTime, Effect, Layer, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { MachineId, MachineInfo } from "@fleetfrog/protocol/domain/machine";
import { TrashedCheckout, TrashId } from "@fleetfrog/protocol/domain/trash";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { demoMachines } from "../../demo/demoFleetData.ts";
import { machineInfo } from "../../demo/demoWorld.ts";
import { MachineStore } from "../../machines/machineStore.ts";
import { JsonColumn } from "../database.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const machineId = MachineId.make(randomUUID());
const longAgo = DateTime.makeUnsafe("2026-01-01T00:00:00.000Z");
const upgradedAfter = DateTime.nowUnsafe();

const trashed: TrashedCheckout = {
  id: TrashId.make(randomUUID()),
  originalPath: "/orchard",
  identity: { _tag: "RootCommit", sha: "0123456789abcdef" },
  directoryName: "orchard",
  branch: "main",
  lastCommit: null,
  trashedAt: longAgo,
  sizeBytes: 4096,
  worktrees: [],
};

const upgrade = upgradedTestDatabase(
  "0098_trashFirstSeen",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const [spec] = demoMachines;
    assert(spec);

    yield* sql`insert into machines ${sql.insert({
      id: machineId,
      token_hash: "fixture",
      info_json: yield* Schema.encodeEffect(JsonColumn(MachineInfo))(
        machineInfo(spec, longAgo, "1.2.0"),
      ),
      discovery_roots_json: "[]",
      paired_at: DateTime.formatIso(longAgo),
      trash_json: yield* Schema.encodeEffect(JsonColumn(Schema.Array(TrashedCheckout)))([trashed]),
    })}`;
  }),
);

test(
  "trash from before the upgrade counts as first seen at the upgrade, also after the next report",
  liveEffect(() =>
    Effect.gen(function* () {
      const machines = yield* MachineStore;
      const { trash } = yield* machines.find(machineId);
      const [item] = trash;
      assert(item);

      assert.deepEqual(trash, [{ ...trashed, firstSeenAt: item.firstSeenAt }]);
      assert(DateTime.isGreaterThanOrEqualTo(item.firstSeenAt, upgradedAfter));

      yield* machines.recordTrash({ machineId, items: [trashed] });
      assert.deepEqual((yield* machines.find(machineId)).trash, trash);
    }).pipe(Effect.provide(MachineStore.layer.pipe(Layer.provide(upgrade)))),
  ),
);
